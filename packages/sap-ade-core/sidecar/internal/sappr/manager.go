package sappr

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/jobs"
	"sap-ade-sidecar/internal/sappr/fsm"
	"sap-ade-sidecar/internal/store"
)

type (
	ManagerOptions struct {
		PublicationStore *PublicationStore
		Storage          store.KVStore
		Blobs            BlobStore
		Clock            func() time.Time
	}
	Manager struct {
		store          *PublicationStore
		blobs          BlobStore
		clock          func() time.Time
		mu             sync.Mutex
		diffStatsMu    sync.RWMutex
		diffStatsCache map[prDiffStatsCacheKey]prDiffStats
	}
	CommitRequest struct {
		WorkspaceID, OwnerThreadID, WorktreePath, Branch, ProfileID, BaseEnv string
		PrID, DependsOn, Title, Body, CommitTitle, CommitBody, Message       string
		RequestedTransport, TransportDescription, LegacyPlanID               string
		PrNumber, DependsOnNumber                                            int
		CreateNew, DependsOnSet, ReplaceSteps                                bool
		IsDraft                                                              *bool
		StepBaseETags, AfterFiles                                            map[string]string
		Files, BaseFiles                                                     map[string][]byte
		DeletedPaths                                                         []string
		TouchedObjects                                                       []SapPrObjectRef
		Steps                                                                []json.RawMessage
		Author                                                               SapPrActor
	}
	CommitResult struct {
		PR      *SapPullRequest `json:"pr"`
		Commit  *SapPrCommit    `json:"commit"`
		Created bool            `json:"created"`
		Version PRVersion       `json:"-"`
	}
	ListFilter struct {
		WorkspaceID, OwnerThreadID, ProfileID string
		State                                 PrState
		ActiveOnly                            bool
	}
	UpdatePatch struct {
		Title, Body, RequestedTransport, TransportDescription, DependsOn, BaseEnv *string
		IsDraft                                                                   *bool
		DependsOnNumber                                                           *int
	}
	TransitionOptions struct {
		Guard                                                                                           *ExecutionGuard
		AcquireExecutionEpoch, ClearResolvedTransport, RestoreMergeJob, ClearActiveJob, SkipGrantRevoke bool
		ClearRecoveryBlock, ClearPendingCheckpoint                                                      bool
		RequireActiveJobID, ResolvedTransport, ActiveJobID, RevokeGrantReason, RevokeGrantIfID          string
		SapConfirmedAt, AttemptID                                                                       string
		RequestedTransport, TransportCreateAttemptedAt                                                  *string
		PendingTransportCreate                                                                          *bool
		MergeJob                                                                                        *SapPrMergeJob
		Reconcile                                                                                       *ReconcileReport
		MergedBy                                                                                        *SapPrActor
		IssueGrant                                                                                      *MergeApprovalGrant
		RecoveryBlock                                                                                   *RecoveryBlock
		PendingCheckpoint                                                                               *PendingCheckpoint
		UpdatedChildETags, BaseBaselineShas, StepBaseETagUpdates                                        map[string]string
		Checks                                                                                          []SapPrCheck
		AttemptMode                                                                                     PublicationAttemptMode
		AttemptOutcome                                                                                  PublicationAttemptOutcome
		AttemptActor                                                                                    SapPrActor
		ReceiptUpdates                                                                                  []MutationReceiptRecord
		OutboxEffects                                                                                   []fsm.OutboxEffect
	}
	AtomicMergeStartParams struct {
		PrID, ExpectedGrantID, IgnoreActiveJobID string
		Mode                                     MergeStartMode
		Request                                  MergeStartRequest
		ParentGuard                              *ExecutionGuard
		GrantTTL                                 time.Duration
		ResumeAttempt                            int
		Transition                               TransitionOptions
		JobsToSave                               []jobs.BackgroundJob
		ActiveJobIDs, IgnoreActiveJobIDs         []string
	}
	AtomicReconcileStartParams struct {
		PrID, IgnoreActiveJobID, OrphanReason string
		ParentGuard                           *ExecutionGuard
		Transition                            TransitionOptions
		JobsToSave                            []jobs.BackgroundJob
		ActiveJobIDs, IgnoreActiveJobIDs      []string
		MarkOrphansForRecovery                bool
	}
	CreateReviewThreadRequest struct {
		Path, Side, CommitOID, Body string
		Line                        int
		Author                      SapPrActor
	}
	partialReplacePlan struct {
		confirmedSteps                                                    []MergeStep
		confirmedStatuses                                                 []ReconcileStepStatus
		dedupKeys, preservedPaths, preservedMethodPaths, preservedETagKey map[string]bool
	}
)

func NewManager(opts ManagerOptions) (*Manager, error) {
	ps := opts.PublicationStore
	if ps == nil {
		if opts.Storage == nil {
			return nil, errors.New("sappr storage is required")
		}
		ps = NewPublicationStore(opts.Storage)
	}
	if ps.KV() == nil {
		return nil, errors.New("sappr storage is required")
	}
	blobs, clk := opts.Blobs, opts.Clock
	if clk == nil {
		clk = time.Now
	}
	if blobs == nil {
		blobs = ps
	}
	return &Manager{store: ps, blobs: blobs, clock: clk}, nil
}

func (m *Manager) PublicationStore() *PublicationStore {
	if m == nil {
		return nil
	}
	return m.store
}
func (m *Manager) Blobs() BlobStore   { return m.blobs }
func (m *Manager) nowRFC3339() string { return m.clock().UTC().Format(time.RFC3339Nano) }

func errPRNotFound(prID string) error {
	return NewDomainError(ErrCodeNotFound, fmt.Sprintf("pull request %q not found", prID), map[string]any{"prId": prID})
}
func requireTxPR(tx *PublicationTx, prID string) (*SapPullRequest, error) {
	if pr, ok, err := tx.GetPR(prID); err != nil {
		return nil, err
	} else if !ok || pr == nil {
		return nil, errPRNotFound(prID)
	} else {
		return pr, nil
	}
}
func (m *Manager) getPRLocked(ctx context.Context, prID string) (*SapPullRequest, error) {
	if pr, ok, err := m.store.GetPR(ctx, prID); err != nil {
		return nil, err
	} else if !ok || pr == nil {
		return nil, errPRNotFound(prID)
	} else {
		return pr, nil
	}
}
func (m *Manager) runPRTx(ctx context.Context, prID string, required bool, fn func(*PublicationTx, *SapPullRequest) error) (*SapPullRequest, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out *SapPullRequest
	err := m.store.RunInTx(ctx, func(tx *PublicationTx) error {
		pr, ok, err := tx.GetPR(prID)
		if err != nil {
			return err
		}
		if !ok || pr == nil {
			if required {
				return errPRNotFound(prID)
			}
			return nil
		}
		if err := fn(tx, pr); err != nil {
			return err
		}
		out = pr
		return nil
	})
	return out, err
}
func (m *Manager) withPRTx(ctx context.Context, prID string, fn func(*PublicationTx, *SapPullRequest) error) (*SapPullRequest, error) {
	return m.runPRTx(ctx, prID, true, fn)
}

func assignTrimmed(dst *string, raw string) {
	if s := strings.TrimSpace(raw); s != "" {
		*dst = s
	}
}
func mergeTrimmedMap(dst *map[string]string, src map[string]string) {
	if len(src) == 0 {
		return
	}
	if *dst == nil {
		*dst = make(map[string]string, len(src))
	}
	for k, v := range src {
		if tk, tv := strings.TrimSpace(k), strings.TrimSpace(v); tk != "" && tv != "" {
			(*dst)[tk] = tv
		}
	}
}
func cloneStringMap(in map[string]string) map[string]string {
	var out map[string]string
	mergeTrimmedMap(&out, in)
	return out
}

func (m *Manager) putBlobMap(ctx context.Context, files map[string][]byte, normKeys bool, skip func(string) bool) (map[string]string, error) {
	if len(files) == 0 {
		return nil, nil
	}
	out := make(map[string]string, len(files))
	for _, p := range sortedStringKeys(files) {
		k := p
		if normKeys {
			if k = normalizePRPath(p); k == "" {
				continue
			}
		}
		if skip != nil && skip(k) {
			continue
		}
		sha, err := m.blobs.Put(ctx, files[p])
		if err != nil {
			return nil, err
		}
		out[k] = sha
	}
	return out, nil
}

func (m *Manager) Commit(ctx context.Context, req CommitRequest) (*CommitResult, error) {
	wsID, profID := strings.TrimSpace(req.WorkspaceID), strings.TrimSpace(req.ProfileID)
	if wsID == "" || profID == "" {
		return nil, NewDomainError(ErrCodeInvalidState, "workspaceId and profileId are required", nil)
	}
	baseEnv, err := NormalizeBaseEnv(req.BaseEnv)
	if err != nil {
		return nil, err
	}
	if req.ReplaceSteps && len(req.Steps) == 0 && len(req.Files) == 0 && len(req.AfterFiles) == 0 && len(req.TouchedObjects) == 0 {
		return nil, NewDomainError(ErrCodeInvalidState, "replaceSteps: true requires at least one step or file path", map[string]any{"replaceSteps": true})
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	profilePRs, err := m.store.GetProfilePRMap(ctx, profID)
	if err != nil {
		return nil, err
	}
	var targetPR *SapPullRequest
	validateTarget := func(pr *SapPullRequest) error {
		if req.ReplaceSteps {
			if err := validateReplaceStepsAllowed(pr); err != nil {
				return err
			}
		}
		if pr.State != StateOpen && pr.State != StateNeedsAttention && pr.State != StateMerged {
			return NewDomainError(ErrCodeInvalidState, fmt.Sprintf("cannot commit to PR#%d in state %q", pr.Number, pr.State), map[string]any{"prId": pr.ID, "prNumber": pr.Number, "state": pr.State})
		}
		if block := ActiveRecoveryBlock(pr); block != nil {
			return NewPendingPublicationError(pr, block, "commit")
		}
		return nil
	}
	if strings.TrimSpace(req.PrID) != "" || req.PrNumber > 0 {
		if strings.TrimSpace(req.PrID) != "" {
			if pr, err := m.getPRLocked(ctx, req.PrID); err != nil {
				return nil, err
			} else if pr.ProfileID != profID || pr.WorkspaceID != wsID {
				return nil, NewDomainError(ErrCodeInvalidState, fmt.Sprintf("PR#%d belongs to workspace %q / profile %q, not %q / %q", pr.Number, pr.WorkspaceID, pr.ProfileID, wsID, profID), map[string]any{"prId": pr.ID, "workspaceId": pr.WorkspaceID, "profileId": pr.ProfileID})
			} else {
				targetPR = pr
			}
		} else {
			for _, pr := range profilePRs {
				if pr.Number == req.PrNumber {
					targetPR = pr
					break
				}
			}
			if targetPR == nil {
				return nil, NewDomainError(ErrCodeNotFound, fmt.Sprintf("pull request #%d not found", req.PrNumber), map[string]any{"prNumber": req.PrNumber})
			}
		}
		if err := validateTarget(targetPR); err != nil {
			return nil, err
		}
	} else if !req.CreateNew && strings.TrimSpace(req.DependsOn) == "" && req.DependsOnNumber <= 0 {
		openPRs, err := m.store.ListActivePRsFiltered(ctx, ActivePRFilter{WorkspaceID: wsID})
		if err != nil {
			return nil, err
		}
		if len(openPRs) == 1 {
			if err := validateTarget(openPRs[0]); err != nil {
				return nil, err
			}
			targetPR = openPRs[0]
		} else if len(openPRs) > 1 {
			sums := make([]map[string]any, len(openPRs))
			for i, p := range openPRs {
				sums[i] = map[string]any{"id": p.ID, "number": p.Number, "title": p.Title, "state": p.State}
			}
			return nil, NewDomainError(ErrCodeTargetAmbiguous, fmt.Sprintf("workspace %q has %d open SAP PRs; specify prId/prNumber or createNew", wsID, len(openPRs)), map[string]any{"workspaceId": wsID, "openPrs": sums})
		}
	}

	now, created := m.nowRFC3339(), targetPR == nil
	reopenedFromMerged := !created && targetPR.State == StateMerged
	var partialPlan *partialReplacePlan
	if !created && req.ReplaceSteps {
		partialPlan, _ = detectPartialReplaceSteps(targetPR)
	}
	resolveDep := func(childID string) (*SapPullRequest, error) {
		return resolveDependencyWithLookup(profilePRs, profID, childID, req.DependsOn, req.DependsOnNumber, func(id string) (*SapPullRequest, bool, error) { return m.store.GetPR(ctx, id) })
	}
	var parentPR *SapPullRequest
	if created {
		if parentPR, err = resolveDep(""); err != nil {
			return nil, err
		}
		targetPR = &SapPullRequest{
			ID: "pr-" + uuid.NewString(), WorkspaceID: wsID, OwnerThreadID: strings.TrimSpace(req.OwnerThreadID),
			WorktreePath: strings.TrimSpace(req.WorktreePath), Branch: strings.TrimSpace(req.Branch), ProfileID: profID, BaseEnv: baseEnv,
			Title: strings.TrimSpace(req.Title), Body: req.Body, State: StateOpen, IsDraft: req.IsDraft != nil && *req.IsDraft,
			RequestedTransport: strings.TrimSpace(req.RequestedTransport), TransportDescription: strings.TrimSpace(req.TransportDescription),
			BaseBaseline: map[string]string{}, StepBaseETags: cloneStringMap(req.StepBaseETags), Commits: []SapPrCommit{}, Author: req.Author, CreatedAt: now, UpdatedAt: now,
		}
		if parentPR != nil {
			targetPR.DependsOn, targetPR.DependsOnNumber = parentPR.ID, parentPR.Number
		}
	} else {
		if req.DependsOnSet || strings.TrimSpace(req.DependsOn) != "" || req.DependsOnNumber > 0 {
			if parentPR, err = resolveDep(targetPR.ID); err != nil {
				return nil, err
			}
			if parentPR != nil {
				targetPR.DependsOn, targetPR.DependsOnNumber = parentPR.ID, parentPR.Number
			} else {
				targetPR.DependsOn, targetPR.DependsOnNumber = "", 0
			}
		}
		assignTrimmed(&targetPR.Title, req.Title)
		if strings.TrimSpace(req.Body) != "" {
			targetPR.Body = req.Body
		}
		assignTrimmed(&targetPR.WorktreePath, req.WorktreePath)
		assignTrimmed(&targetPR.Branch, req.Branch)
		assignTrimmed(&targetPR.RequestedTransport, req.RequestedTransport)
		assignTrimmed(&targetPR.TransportDescription, req.TransportDescription)
		if req.IsDraft != nil {
			targetPR.IsDraft = *req.IsDraft
		}
		if req.ReplaceSteps {
			targetPR.BaseBaseline, targetPR.StepBaseETags, targetPR.StepExpectedAfterETags = replaceBaseBaselineForCommit(targetPR.BaseBaseline, req, partialPlan), replaceStepBaseETagsForCommit(targetPR.StepBaseETags, req, partialPlan), nil
		} else {
			mergeTrimmedMap(&targetPR.StepBaseETags, req.StepBaseETags)
		}
	}
	if lp := strings.TrimSpace(req.LegacyPlanID); lp != "" && !slices.Contains(targetPR.LegacyPlanIDs, lp) {
		targetPR.LegacyPlanIDs = append(targetPR.LegacyPlanIDs, lp)
	}

	beforeFiles, parentOID := map[string]string{}, ""
	if prevHead := targetPR.HeadCommit(); prevHead != nil {
		parentOID = prevHead.OID
		maps.Copy(beforeFiles, prevHead.AfterFiles)
	} else {
		maps.Copy(beforeFiles, targetPR.BaseBaseline)
	}
	seedBase := func(p, sha string) {
		if _, exists := targetPR.BaseBaseline[p]; exists {
			return
		}
		if targetPR.BaseBaseline == nil {
			targetPR.BaseBaseline = map[string]string{}
		}
		targetPR.BaseBaseline[p] = sha
		if _, inB := beforeFiles[p]; !inB {
			beforeFiles[p] = sha
		}
	}
	if targetPR.DependsOn != "" {
		if parentPR == nil {
			parentPR = profilePRs[targetPR.DependsOn]
		}
		if parentPR != nil && parentPR.HeadCommit() != nil {
			parentAfter := parentPR.HeadCommit().AfterFiles
			forEachCommitPath(req, func(p string) {
				if sha, ok := parentAfter[p]; ok {
					seedBase(p, sha)
				}
			})
		}
	}
	if baseSHAs, err := m.putBlobMap(ctx, req.BaseFiles, false, func(p string) bool { _, exists := targetPR.BaseBaseline[p]; return exists }); err != nil {
		return nil, err
	} else {
		for p, sha := range baseSHAs {
			seedBase(p, sha)
		}
	}

	afterFiles := make(map[string]string, len(beforeFiles)+len(req.Files)+len(req.AfterFiles))
	if !req.ReplaceSteps {
		maps.Copy(afterFiles, beforeFiles)
	}
	for p, sha := range req.AfterFiles {
		if !canonical.IsValidHex64(sha) {
			return nil, NewDomainError(ErrCodeBlobNotFound, fmt.Sprintf("invalid blob digest %q for %s", sha, p), map[string]any{"path": p, "sha": sha})
		}
		if !partialPlan.isPreservedPath(p) {
			afterFiles[p] = sha
		}
	}
	if fileSHAs, err := m.putBlobMap(ctx, req.Files, false, partialPlan.isPreservedPath); err != nil {
		return nil, err
	} else {
		maps.Copy(afterFiles, fileSHAs)
	}
	for _, delPath := range req.DeletedPaths {
		if !partialPlan.isPreservedPath(delPath) && !partialPlan.isPreservedMethodPath(delPath) {
			delete(afterFiles, delPath)
		}
	}
	if partialPlan != nil {
		for p, sha := range beforeFiles {
			if partialPlan.isPreservedPath(p) {
				afterFiles[p] = sha
			} else if partialPlan.isPreservedMethodPath(p) {
				if _, provided := afterFiles[p]; !provided {
					afterFiles[p] = sha
				}
			}
		}
	}

	steps := make([]json.RawMessage, len(req.Steps))
	for i, raw := range req.Steps {
		steps[i] = slices.Clone(raw)
	}
	var newUnapplied int
	if partialPlan != nil {
		steps, newUnapplied = mergePartialReplaceSteps(partialPlan, steps)
	}
	contentHash, err := computeContentHash(afterFiles, steps, targetPR.ProfileID)
	if err != nil {
		return nil, err
	}
	diffPage, err := DiffFileMaps(ctx, m.blobs, beforeFiles, afterFiles, 0, 0)
	if err != nil {
		return nil, err
	}
	touched := normalizeObjectRefs(req.TouchedObjects)
	if partialPlan != nil {
		touched = mergePartialReplaceTouchedObjects(partialPlan, touched)
	}
	var prevHead *SapPrCommit
	if !created && !req.ReplaceSteps {
		prevHead = targetPR.HeadCommit()
	}
	touched = m.reconcileCommitTouchedClassMethods(ctx, targetPR, prevHead, afterFiles, steps, touched)

	var committed SapPrCommit
	var commitVersion PRVersion
	if err := m.store.RunInTx(ctx, func(tx *PublicationTx) error {
		if !created && req.ReplaceSteps {
			if err := validateReplaceStepsTx(tx, targetPR); err != nil {
				return err
			}
		}
		if created {
			num, err := tx.NextPRNumber(profID)
			if err != nil {
				return err
			}
			targetPR.Number, targetPR.Title = num, firstNonEmpty(targetPR.Title, req.Message, fmt.Sprintf("SAP PR #%d", num))
		}
		msg := firstNonEmpty(req.Message, req.CommitTitle, targetPR.Title)
		oid, err := computeCommitOID(targetPR.ID, parentOID, contentHash, msg, now, len(targetPR.Commits)+1)
		if err != nil {
			return err
		}
		committed = SapPrCommit{
			OID: oid, ParentOID: parentOID, ContentHash: contentHash, Title: firstNonEmpty(req.CommitTitle, msg),
			Body: strings.TrimSpace(req.CommitBody), Message: msg, Author: req.Author, CreatedAt: now,
			BeforeFiles: beforeFiles, AfterFiles: afterFiles, TouchedObjects: touched, Steps: steps,
			ReplaceSteps: req.ReplaceSteps, Additions: diffPage.Additions, Deletions: diffPage.Deletions, ChangedFiles: diffPage.ChangedFiles,
		}
		targetPR.Commits, targetPR.HeadCommitOID, targetPR.UpdatedAt = append(targetPR.Commits, committed), committed.OID, now
		if !created {
			targetPR.ExecutionEpoch++
		}
		if partialPlan != nil {
			targetPR.LastReconcile = &ReconcileReport{
				Outcome: "reverted_to_open", CheckedAt: now, CommitOID: committed.OID, RecordedSteps: len(partialPlan.confirmedSteps), RemainingSteps: newUnapplied,
				StepStatuses: cloneReconcileStepStatuses(partialPlan.confirmedStatuses),
				Summary:      fmt.Sprintf("Частичная замена неприменённых шагов: сохранено %d применённых, заменено %d оставшихся.", len(partialPlan.confirmedSteps), newUnapplied),
			}
		}
		if targetPR.State == StateMerged || reopenedFromMerged {
			targetPR.State, targetPR.MergedBy, targetPR.ActiveJobID, targetPR.ClosedAt = StateOpen, nil, "", ""
		} else if targetPR.State == StateNeedsAttention && CanResetPublicationEvidence(targetPR) {
			targetPR.State = StateOpen
			if isAutoReconciledZeroApplied(targetPR) {
				targetPR.LastReconcile = nil
			}
		}
		if err := tx.RevokeGrantIfMatch(targetPR, "new_commit_pushed", ""); err != nil {
			return err
		}
		targetPR.Checks, targetPR.SyncedTargetFiles = nil, nil
		if targetPR.DependsOn != "" {
			if parentPR == nil {
				parentPR = profilePRs[targetPR.DependsOn]
			}
			targetPR.Checks = UpsertCheck(targetPR.Checks, EvaluateStackDependencyCheck(targetPR, parentPR, now))
		}
		if ver, err := tx.SavePRWithVersion(targetPR); err != nil {
			return err
		} else {
			commitVersion = ver
		}
		if reopenedFromMerged {
			_, err = m.propagateParentTransitionWithPreETagsTx(tx, targetPR, now, nil, nil, true)
			return err
		}
		return nil
	}); err != nil {
		return nil, err
	}
	return &CommitResult{PR: targetPR, Commit: &committed, Created: created, Version: commitVersion}, nil
}

func isTransportCreatedByPublication(pr *SapPullRequest, tr string) bool {
	if tr = strings.TrimSpace(tr); tr == "" {
		return false
	}
	if pr == nil {
		return true
	}
	reqTR := strings.TrimSpace(pr.RequestedTransport)
	return reqTR == "" || strings.HasPrefix(reqTR, "$") || !strings.EqualFold(reqTR, tr)
}

func (p *partialReplacePlan) isPreservedPath(raw string) bool {
	if p == nil {
		return false
	}
	norm := normalizePRPath(raw)
	return p.preservedPaths[raw] || (norm != "" && p.preservedPaths[norm])
}

func (p *partialReplacePlan) isPreservedMethodPath(raw string) bool {
	if p == nil {
		return false
	}
	norm := normalizePRPath(raw)
	return p.preservedMethodPaths[raw] || (norm != "" && p.preservedMethodPaths[norm])
}

func detectPartialReplaceSteps(pr *SapPullRequest) (*partialReplacePlan, bool) {
	if pr == nil || pr.State != StateOpen || ActiveRecoveryBlock(pr) != nil || pr.RecoveryBlock != nil ||
		strings.TrimSpace(pr.ActiveJobID) != "" || pr.PendingCheckpoint != nil ||
		strings.TrimSpace(pr.SapConfirmedAt) != "" || strings.TrimSpace(pr.MergedAt) != "" ||
		pr.PendingTransportCreate || hasUncertainTransportCreate(pr) {
		return nil, false
	}
	rec := pr.LastReconcile
	if rec == nil || !strings.EqualFold(strings.TrimSpace(rec.Outcome), "reverted_to_open") || !commitMatchesHead(pr, rec.CommitOID) ||
		rec.UnknownSteps > 0 || rec.HasUnknownOutcomes() || hasCTSBlockEvidence(rec) || isTransportUnresolvedReport(rec) {
		return nil, false
	}
	curSteps := ExtractMergeSteps(pr)
	if len(curSteps) == 0 {
		return nil, false
	}
	applied := make(map[int]ReconcileStepStatus)
	for _, st := range rec.StepStatuses {
		switch st.EffectiveOutcome() {
		case ReconcileUnknown:
			return nil, false
		case ReconcileConfirmedApplied:
			idx, ok := matchStepStatusIndex(st, curSteps)
			if !ok {
				return nil, false
			}
			applied[idx] = st
		}
	}
	if len(applied) == 0 {
		return nil, false
	}
	p := &partialReplacePlan{dedupKeys: map[string]bool{}, preservedPaths: map[string]bool{}, preservedMethodPaths: map[string]bool{}, preservedETagKey: map[string]bool{}}
	for _, st := range curSteps {
		rs, ok := applied[st.Index]
		if !ok {
			continue
		}
		p.confirmedSteps = append(p.confirmedSteps, st)
		rs.StepIndex = len(p.confirmedSteps) - 1
		if rs.Identity != nil {
			id := *rs.Identity
			id.Index = rs.StepIndex
			rs.Identity = &id
		}
		p.confirmedStatuses = append(p.confirmedStatuses, rs)
		op, am := parseStepOpAndArgs(st.Raw)
		p.dedupKeys[mergeStepDedupKey(st, op, am, 0, st.Index)] = true
		if isClassMethodMergeStep(st) {
			if st.Path != "" {
				p.preservedMethodPaths[st.Path] = true
				if norm := normalizePRPath(st.Path); norm != "" {
					p.preservedMethodPaths[norm] = true
				}
			}
			if mk := stepClassMethodETagKey(st); mk != "" {
				p.preservedETagKey[mk] = true
			}
			continue
		}
		if st.Path != "" {
			p.preservedPaths[st.Path] = true
			if norm := normalizePRPath(st.Path); norm != "" {
				p.preservedPaths[norm], p.preservedETagKey[norm] = true, true
			}
		}
		if pk := stepClassPartETagKey(st); pk != "" {
			p.preservedETagKey[pk] = true
		} else if st.ObjectKey != "" {
			p.preservedETagKey[st.ObjectKey] = true
		}
	}
	return p, len(p.confirmedSteps) > 0
}

func mergePartialReplaceSteps(p *partialReplacePlan, incoming []json.RawMessage) ([]json.RawMessage, int) {
	out := make([]json.RawMessage, 0, len(p.confirmedSteps)+len(incoming))
	for _, st := range p.confirmedSteps {
		if len(st.Raw) > 0 {
			out = append(out, slices.Clone(st.Raw))
		} else {
			raw, _ := json.Marshal(map[string]any{"tool": defaultOpForType(st.ObjectType), "args": map[string]any{"type": st.ObjectType, "name": st.ObjectName, "expectedEtag": st.ExpectedETag}, "path": st.Path})
			out = append(out, raw)
		}
	}
	added := 0
	for i, raw := range incoming {
		st := parseSingleRawStep(raw, i)
		op, am := parseStepOpAndArgs(raw)
		if !p.dedupKeys[mergeStepDedupKey(st, op, am, 0, i)] {
			out, added = append(out, raw), added+1
		}
	}
	return out, added
}

func mergePartialReplaceTouchedObjects(p *partialReplacePlan, incoming []SapPrObjectRef) []SapPrObjectRef {
	out := slices.Clone(incoming)
	indexByKey := make(map[string]int, len(out))
	for i, ref := range out {
		if ref.ObjectKey != "" {
			indexByKey[ref.ObjectKey] = i
		}
	}
	for _, st := range p.confirmedSteps {
		if st.ObjectKey == "" {
			continue
		}
		method := StepMethod(st)
		if idx, exists := indexByKey[st.ObjectKey]; exists {
			if st.Path != "" && !slices.Contains(out[idx].Paths, st.Path) {
				out[idx].Paths = append(out[idx].Paths, st.Path)
			}
			if method != "" && len(out[idx].Methods) > 0 && !slices.Contains(out[idx].Methods, method) {
				out[idx].Methods = append(out[idx].Methods, method)
			}
			continue
		}
		indexByKey[st.ObjectKey] = len(out)
		var paths, methods []string
		if st.Path != "" {
			paths = []string{st.Path}
		}
		if method != "" {
			methods = []string{method}
		}
		out = append(out, SapPrObjectRef{ObjectType: st.ObjectType, ObjectName: st.ObjectName, ObjectKey: st.ObjectKey, Methods: methods, Paths: paths})
	}
	return normalizeObjectRefs(out)
}

func newReplaceStepsBlockedError(pr *SapPullRequest, reason string) *DomainError {
	block := cmp.Or(BuildRecoveryBlockFromPR(pr, ""), &RecoveryBlock{Active: true, Reason: RecoveryReasonPendingPublication})
	block.Summary = firstNonEmpty(block.Summary, reason)
	de := NewPendingPublicationError(pr, block, "commit(replaceSteps)")
	if de.Details == nil {
		de.Details = map[string]any{}
	}
	de.Details["replaceSteps"] = true
	if r := strings.TrimSpace(reason); r != "" {
		de.Details["reason"] = r
	}
	return de
}

func jobStateBlocksReplace(pr *SapPullRequest, state, createdTR string, completed int, isPartial, allowSucceeded bool) bool {
	st := strings.ToLower(strings.TrimSpace(state))
	return st == "queued" || st == "running" || (!allowSucceeded && st == "succeeded") || (!isPartial && isTransportCreatedByPublication(pr, createdTR)) || (!isPartial && completed > 0)
}

func validateReplaceStepsAllowed(pr *SapPullRequest) error {
	if pr == nil {
		return nil
	}
	if pr.State == StateClosed {
		return NewDomainError(ErrCodeInvalidState, fmt.Sprintf("cannot commit with replaceSteps=true to closed PR#%d", pr.Number), map[string]any{"prId": pr.ID, "prNumber": pr.Number, "state": pr.State, "replaceSteps": true})
	}
	for _, block := range []*RecoveryBlock{ActiveRecoveryBlock(pr), pr.RecoveryBlock} {
		if block != nil {
			de := NewPendingPublicationError(pr, block, "commit(replaceSteps)")
			de.Details["replaceSteps"] = true
			return de
		}
	}
	autoZero := isAutoReconciledZeroApplied(pr)
	_, isPartial := detectPartialReplaceSteps(pr)
	uncertainTR := hasUncertainTransportCreate(pr)
	for _, chk := range []struct {
		bad bool
		msg string
	}{
		{pr.State != StateOpen && !(pr.State == StateNeedsAttention && autoZero), fmt.Sprintf("PR state is %q", pr.State)},
		{strings.TrimSpace(pr.ActiveJobID) != "", fmt.Sprintf("active publication job %q is in progress", pr.ActiveJobID)},
		{pr.PendingCheckpoint != nil, "pending checkpoint proves SAP publication already occurred"},
		{strings.TrimSpace(pr.SapConfirmedAt) != "" || strings.TrimSpace(pr.MergedAt) != "", "PR already has confirmed SAP publication history"},
		{uncertainTR || (!isPartial && (pr.PendingTransportCreate || strings.TrimSpace(pr.TransportCreateAttemptedAt) != "")), "transport creation was already attempted"},
		{!isPartial && !CanResetPublicationEvidence(pr), "PR has unresolved publication or reconciliation evidence"},
	} {
		if chk.bad {
			return newReplaceStepsBlockedError(pr, chk.msg)
		}
	}
	if mj := pr.LastMergeJob; mj != nil && (jobStateBlocksReplace(pr, mj.State, mj.CreatedTransport, mj.CompletedSteps, isPartial, isPartial || autoZero) || mj.PendingTransportCreate || ((!isPartial || uncertainTR) && strings.TrimSpace(mj.TransportCreateAttemptedAt) != "")) {
		return newReplaceStepsBlockedError(pr, fmt.Sprintf("last merge job %q has state %q, %d completed steps", mj.JobID, mj.State, mj.CompletedSteps))
	}
	if !isPartial && !autoZero && pr.LastReconcile != nil {
		rec, out := pr.LastReconcile, strings.ToLower(strings.TrimSpace(pr.LastReconcile.Outcome))
		if rec.RecordedSteps > 0 || rec.UnknownSteps > 0 || rec.HasUnknownOutcomes() || slices.Contains([]string{"merged", "checkpoint_pending", "auto_resuming", "needs_attention"}, out) || hasStepOutcome(rec, ReconcileConfirmedApplied, ReconcileUnknown, ReconcileConflict) {
			return newReplaceStepsBlockedError(pr, fmt.Sprintf("last reconcile outcome is %q", rec.Outcome))
		}
	}
	return nil
}

func txHasAnyRow(tx *PublicationTx, prID string, queries ...string) (bool, error) {
	sqlTx := tx.sqlTx()
	if sqlTx == nil {
		return false, nil
	}
	id := strings.TrimSpace(prID)
	for _, q := range queries {
		var n int
		args := []any{id}
		if strings.Count(q, "?") == 2 {
			args = append(args, id)
		}
		if err := txQueryRow(tx.txCtx(), tx.sqliteStore(), sqlTx, q, args...).Scan(&n); err != nil {
			return false, err
		}
		if n > 0 {
			return true, nil
		}
	}
	return false, nil
}

func validateReplaceStepsTx(tx *PublicationTx, pr *SapPullRequest) error {
	if tx == nil || pr == nil {
		return nil
	}
	freshPR, err := requireTxPR(tx, pr.ID)
	if err != nil {
		return err
	}
	if err := validateReplaceStepsAllowed(freshPR); err != nil {
		return err
	}
	_, isPartial := detectPartialReplaceSteps(freshPR)
	autoZero := isAutoReconciledZeroApplied(freshPR)
	checkJob := func(job *jobs.BackgroundJob) error {
		if job == nil {
			return nil
		}
		if job.Kind == jobs.KindPrReconcile {
			if st := strings.ToLower(strings.TrimSpace(job.State)); st == "queued" || st == "running" {
				return newReplaceStepsBlockedError(freshPR, fmt.Sprintf("reconcile job %q is active", job.ID))
			}
			return nil
		}
		if jobStateBlocksReplace(freshPR, job.State, job.CreatedTRKORR, job.CompletedSteps, isPartial, false) {
			return newReplaceStepsBlockedError(freshPR, fmt.Sprintf("publication job %q blocks replaceSteps", job.ID))
		}
		for i, stepSt := range job.StepStates {
			s := strings.ToLower(strings.TrimSpace(stepSt))
			if (!isPartial && !autoZero && (s == "running" || s == "unknown")) || (!isPartial && (s == "succeeded" || s == "recorded")) {
				return newReplaceStepsBlockedError(freshPR, fmt.Sprintf("publication job %q step %d has status %q", job.ID, i, stepSt))
			}
		}
		return nil
	}
	if freshPR.LastMergeJob != nil && strings.TrimSpace(freshPR.LastMergeJob.JobID) != "" {
		if job, ok, err := tx.GetJob(freshPR.LastMergeJob.JobID); err != nil {
			return err
		} else if ok {
			if err := checkJob(job); err != nil {
				return err
			}
		}
	}
	if pubJobs, err := tx.listPRPublicationJobs(freshPR.ID); err != nil {
		return err
	} else {
		for i := range pubJobs {
			if err := checkJob(&pubJobs[i]); err != nil {
				return err
			}
		}
	}
	var hasBlocking bool
	switch {
	case isPartial:
		hasBlocking, err = txHasAnyRow(tx, freshPR.ID,
			`SELECT COUNT(*) FROM publication_attempts WHERE pr_id = ? AND (pending_transport_create = 1 OR (resolved_transport = '' AND transport_create_attempted_at <> '') OR outcome_state IN ('in_progress','merged','checkpoint_pending'))`,
			`SELECT COUNT(*) FROM mutation_receipts WHERE pr_id = ? AND attempt_id = (SELECT attempt_id FROM publication_attempts WHERE pr_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT 1) AND (dispatch_state = 'dispatched' OR (dispatch_state = 'uncertain' AND reconcile_outcome NOT IN ('confirmed_applied','confirmed_not_applied')) OR reconcile_outcome IN ('unknown','conflict'))`,
		)
	case autoZero:
		hasBlocking, err = txHasAnyRow(tx, freshPR.ID,
			`SELECT COUNT(*) FROM mutation_receipts WHERE pr_id = ? AND (dispatch_state IN ('dispatched','completed','skipped_prior_confirmed') OR (dispatch_state = 'uncertain' AND reconcile_outcome <> 'confirmed_not_applied') OR reconcile_outcome IN ('confirmed_applied','unknown','conflict'))`,
			`SELECT COUNT(*) FROM publication_attempts WHERE pr_id = ? AND (completed_steps > 0 OR recorded_steps > 0 OR unknown_steps > 0 OR pending_transport_create = 1 OR transport_create_attempted_at <> '' OR outcome_state IN ('in_progress','merged','checkpoint_pending','auto_resuming','accepted_partial'))`,
		)
	default:
		hasBlocking, err = tx.hasRecordedMutationReceipts(freshPR.ID)
	}
	if err != nil {
		return err
	}
	if hasBlocking {
		return newReplaceStepsBlockedError(freshPR, "persisted mutation receipts or publication attempts record SAP writes or uncertain dispatch")
	}
	return nil
}

func forEachCommitPath(req CommitRequest, fn func(string)) {
	for p := range req.Files {
		fn(p)
	}
	for p := range req.AfterFiles {
		fn(p)
	}
	for p := range req.BaseFiles {
		fn(p)
	}
	for _, p := range req.DeletedPaths {
		fn(p)
	}
}

func replaceBaseBaselineForCommit(oldBaseline map[string]string, req CommitRequest, partial *partialReplacePlan) map[string]string {
	if len(oldBaseline) == 0 {
		return nil
	}
	rawSet, normSet := map[string]bool{}, map[string]bool{}
	forEachCommitPath(req, func(p string) {
		if p != "" {
			rawSet[p] = true
			if np := normalizePRPath(p); np != "" {
				normSet[np] = true
			}
		}
	})
	out := map[string]string{}
	for k, sha := range oldBaseline {
		if rawSet[k] || normSet[normalizePRPath(k)] || partial.isPreservedPath(k) || partial.isPreservedMethodPath(k) {
			out[k] = sha
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func replaceStepBaseETagsForCommit(oldETags map[string]string, req CommitRequest, partial *partialReplacePlan) map[string]string {
	activeKeys, activeNorm := map[string]bool{}, map[string]bool{}
	addP := func(p string) {
		if t := strings.TrimSpace(p); t != "" {
			activeKeys[t] = true
			if np := normalizePRPath(t); np != "" {
				activeNorm[np] = true
			}
		}
	}
	forEachCommitPath(req, addP)
	for _, ref := range normalizeObjectRefs(req.TouchedObjects) {
		if ref.ObjectKey != "" {
			activeKeys[ref.ObjectKey] = true
		}
		for _, p := range ref.Paths {
			addP(p)
		}
	}
	for i, raw := range req.Steps {
		st := parseSingleRawStep(raw, i)
		if mk := stepClassMethodETagKey(st); mk != "" {
			activeKeys[mk] = true
			continue
		}
		if pk := stepClassPartETagKey(st); pk != "" {
			activeKeys[pk] = true
		} else if st.ObjectKey != "" {
			activeKeys[st.ObjectKey] = true
		}
		addP(st.Path)
	}
	out := make(map[string]string, len(req.StepBaseETags))
	for k, v := range oldETags {
		if tk, tv := strings.TrimSpace(k), strings.TrimSpace(v); tk != "" && tv != "" && ((partial != nil && (partial.preservedETagKey[tk] || partial.isPreservedPath(tk))) || activeKeys[tk] || activeNorm[normalizePRPath(tk)]) {
			out[tk] = tv
		}
	}
	for k, v := range req.StepBaseETags {
		if tk, tv := strings.TrimSpace(k), strings.TrimSpace(v); tk != "" && tv != "" {
			if partial != nil && (partial.preservedETagKey[tk] || partial.isPreservedPath(tk)) {
				if _, exists := out[tk]; exists {
					continue
				}
			}
			out[tk] = tv
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func resolveDependencyWithLookup(profilePRs map[string]*SapPullRequest, profID, childID, dependsOn string, dependsOnNumber int, getGlobal func(string) (*SapPullRequest, bool, error)) (*SapPullRequest, error) {
	depID := strings.TrimSpace(dependsOn)
	if depID == "" && dependsOnNumber > 0 {
		for _, pr := range profilePRs {
			if pr != nil && pr.Number == dependsOnNumber {
				depID = pr.ID
				break
			}
		}
		if depID == "" {
			return nil, NewDomainError(ErrCodeParentNotFound, fmt.Sprintf("parent PR#%d not found in profile %q", dependsOnNumber, profID), map[string]any{"dependsOnNumber": dependsOnNumber})
		}
	}
	if depID == "" {
		return nil, nil
	}
	if _, ok := profilePRs[depID]; !ok {
		if gp, found, err := getGlobal(depID); err != nil {
			return nil, err
		} else if found && gp != nil {
			profilePRs[depID] = gp
		}
	}
	if err := ValidateDependency(profilePRs, childID, profID, depID); err != nil {
		return nil, err
	}
	parent := profilePRs[depID]
	if dependsOnNumber > 0 && parent.Number != dependsOnNumber {
		return nil, NewDomainError(ErrCodeInvalidState, fmt.Sprintf("conflicting dependency spec: dependsOn %q is PR#%d, does not match #%d", parent.ID, parent.Number, dependsOnNumber), map[string]any{"dependsOn": parent.ID, "resolvedNumber": parent.Number, "dependsOnNumber": dependsOnNumber})
	}
	return parent, nil
}

func computeContentHash(afterFiles map[string]string, steps []json.RawMessage, profileID string) (string, error) {
	cSteps := make([]any, 0, len(steps))
	for _, s := range steps {
		if len(s) == 0 {
			continue
		}
		var parsed any
		if err := json.Unmarshal(s, &parsed); err != nil {
			return "", fmt.Errorf("invalid step JSON: %w", err)
		}
		cSteps = append(cSteps, parsed)
	}
	return canonical.Digest(map[string]any{"afterFiles": afterFiles, "steps": cSteps, "profileId": profileID})
}

func computeCommitOID(prID, parentOID, contentHash, message, createdAt string, seq int) (string, error) {
	c, err := canonical.CanonicalJSON(map[string]any{"prId": prID, "parentOid": parentOID, "contentHash": contentHash, "message": message, "createdAt": createdAt, "seq": seq})
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256([]byte(c))
	return hex.EncodeToString(sum[:])[:40], nil
}

func (m *Manager) reconcileCommitTouchedClassMethods(ctx context.Context, targetPR *SapPullRequest, prevHead *SapPrCommit, afterFiles map[string]string, currSteps []json.RawMessage, touched []SapPrObjectRef) []SapPrObjectRef {
	if len(touched) == 0 {
		return touched
	}
	hasFull := map[string]bool{}
	recSteps := func(raws []json.RawMessage) {
		for _, raw := range raws {
			if st := parseSingleRawStep(raw, 0); st.ObjectKey != "" {
				op, am := parseStepOpAndArgs(raw)
				if ((op == "" || op == "sap_write_source") && stepMethodFromRaw(raw, am) == "") ||
					slices.Contains([]string{"sap_write_class_part", "sap_write_class_blocks", "sap_create_class_component", "sap_delete_class_component", "sap_move_method_visibility", "sap_delete_object"}, op) {
					hasFull[st.ObjectKey] = true
				}
			}
		}
	}
	prevByObj := map[string]SapPrObjectRef{}
	if prevHead != nil && targetPR != nil {
		for _, c := range effectivePRCommits(targetPR) {
			recSteps(c.Steps)
			for _, r := range normalizeObjectRefs(c.TouchedObjects) {
				if r.ObjectKey == "" {
					continue
				}
				if ex, ok := prevByObj[r.ObjectKey]; ok {
					if ex.Package == "$TMP" {
						r.Package = "$TMP"
					}
					if len(ex.Methods) == 0 {
						r.Methods = nil
					}
				}
				prevByObj[r.ObjectKey] = r
			}
		}
	} else if prevHead != nil {
		for _, r := range normalizeObjectRefs(prevHead.TouchedObjects) {
			if r.ObjectKey != "" {
				prevByObj[r.ObjectKey] = r
			}
		}
	}
	recSteps(currSteps)
	for i := range touched {
		if touched[i].ObjectType != "CLASS" {
			continue
		}
		k := touched[i].ObjectKey
		prev, hadPrev := prevByObj[k]
		if touched[i].Package == "$TMP" || (hadPrev && prev.Package == "$TMP") || hasFull[k] {
			touched[i].Methods = nil
			continue
		}
		mainPath := ""
		for _, rp := range touched[i].Paths {
			if p := normalizePRPath(rp); p != "" && strings.HasSuffix(strings.ToLower(p), ".clas.abap") {
				if _, _, isPart := parseClassPartSuffix(p); !isPart {
					mainPath = p
					break
				}
			}
		}
		if prevHead != nil && targetPR != nil && mainPath != "" && m.blobs != nil {
			if bSHA, aSHA := targetPR.BaseBaseline[mainPath], afterFiles[mainPath]; bSHA != "" && aSHA != "" {
				if bb, e1 := m.blobs.Get(ctx, bSHA); e1 == nil && len(bb) > 0 {
					if ab, e2 := m.blobs.Get(ctx, aSHA); e2 == nil && len(ab) > 0 {
						bl, al := canonical.NormalizeLines(string(bb)), canonical.NormalizeLines(string(ab))
						if abap.IsClassMainSource(bl) && abap.IsClassMainSource(al) {
							if len(touched[i].Methods) == 0 || (hadPrev && len(prev.Methods) == 0) {
								touched[i].Methods = nil
							} else if methods, ok := abap.DetectChangedClassMethods(bl, al); ok {
								touched[i].Methods = methods
							} else {
								touched[i].Methods = nil
							}
							continue
						}
					}
				}
			}
		}
		if hadPrev {
			if len(prev.Methods) == 0 || len(touched[i].Methods) == 0 {
				touched[i].Methods = nil
			} else {
				touched[i].Methods = normalizeMethods(append(slices.Clone(prev.Methods), touched[i].Methods...))
			}
		}
	}
	return touched
}

func normalizeObjectRefs(refs []SapPrObjectRef) []SapPrObjectRef {
	if len(refs) == 0 {
		return nil
	}
	out := make([]SapPrObjectRef, 0, len(refs))
	for _, r := range refs {
		ct, name, key := CanonicalObjectType(r.ObjectType), strings.ToUpper(strings.TrimSpace(r.ObjectName)), r.ObjectKey
		if ct != "" && name != "" {
			key = ct + ":" + name
		}
		out = append(out, SapPrObjectRef{ct, name, key, normalizeMethods(r.Methods), dedupeSortedStrings(r.Paths), strings.ToUpper(strings.TrimSpace(r.Package))})
	}
	return out
}

func (m *Manager) Get(ctx context.Context, prID string) (*SapPullRequest, error) {
	return m.getPRLocked(ctx, prID)
}

func (m *Manager) GetByNumber(ctx context.Context, profileID string, number int) (*SapPullRequest, error) {
	if pr, ok, err := m.store.GetByNumber(ctx, profileID, number); err != nil {
		return nil, err
	} else if ok && pr != nil {
		return pr, nil
	}
	return nil, NewDomainError(ErrCodeNotFound, fmt.Sprintf("pull request #%d not found", number), map[string]any{"profileId": profileID, "prNumber": number})
}

func (m *Manager) List(ctx context.Context, f ListFilter) ([]*SapPullRequest, error) {
	if f.ActiveOnly && f.State != "" && !f.State.IsActive() {
		return []*SapPullRequest{}, nil
	}
	var cands []*SapPullRequest
	var err error
	if f.ActiveOnly || (f.State != "" && f.State.IsActive()) {
		af := ActivePRFilter{ProfileID: f.ProfileID, WorkspaceID: f.WorkspaceID, OwnerThreadID: f.OwnerThreadID}
		if f.State != "" {
			af.States = []PrState{f.State}
		}
		cands, err = m.store.ListActivePRsFiltered(ctx, af)
	} else if strings.TrimSpace(f.ProfileID) != "" {
		if pm, e := m.store.GetProfilePRMap(ctx, f.ProfileID); e != nil {
			err = e
		} else {
			cands = slices.Collect(maps.Values(pm))
		}
	} else {
		cands, err = m.store.ListAllPRs(ctx)
	}
	if err != nil {
		return nil, err
	}
	out := make([]*SapPullRequest, 0, len(cands))
	for _, pr := range cands {
		if (f.WorkspaceID == "" || pr.WorkspaceID == f.WorkspaceID) && (f.OwnerThreadID == "" || pr.OwnerThreadID == f.OwnerThreadID) && (f.State == "" || pr.State == f.State) && (!f.ActiveOnly || pr.State.IsActive()) {
			out = append(out, pr)
		}
	}
	slices.SortFunc(out, func(a, b *SapPullRequest) int {
		return cmp.Or(cmp.Compare(b.Number, a.Number), cmp.Compare(a.ID, b.ID))
	})
	return out, nil
}

func (m *Manager) ListOpenByWorkspace(ctx context.Context, workspaceID string) ([]*SapPullRequest, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if ws := strings.TrimSpace(workspaceID); ws != "" {
		return m.store.ListActivePRsFiltered(ctx, ActivePRFilter{WorkspaceID: ws})
	}
	return []*SapPullRequest{}, nil
}

func (m *Manager) Update(ctx context.Context, prID string, patch UpdatePatch) (*SapPullRequest, error) {
	return m.withPRTx(ctx, prID, func(tx *PublicationTx, pr *SapPullRequest) error {
		if pr.State.IsTerminal() || pr.State == StateMerging || pr.State == StateReconciling || pr.State == StateCheckpointPending {
			return NewDomainError(ErrCodeInvalidState, fmt.Sprintf("cannot update PR#%d in state %q", pr.Number, pr.State), map[string]any{"state": pr.State})
		}
		if block := ActiveRecoveryBlock(pr); block != nil {
			return NewPendingPublicationError(pr, block, "update")
		}
		now, modified := m.nowRFC3339(), false
		if patch.BaseEnv != nil {
			if env, err := NormalizeBaseEnv(*patch.BaseEnv); err != nil {
				return err
			} else if pr.BaseEnv != env {
				pr.BaseEnv, modified = env, true
			}
		}
		for _, p := range []struct {
			dst, raw *string
		}{{&pr.Title, patch.Title}, {&pr.TransportDescription, patch.TransportDescription}} {
			if p.raw != nil {
				if s := strings.TrimSpace(*p.raw); *p.dst != s {
					*p.dst, modified = s, true
				}
			}
		}
		if patch.Body != nil && pr.Body != *patch.Body {
			pr.Body, modified = *patch.Body, true
		}
		if patch.IsDraft != nil && pr.IsDraft != *patch.IsDraft {
			pr.IsDraft, modified = *patch.IsDraft, true
		}
		if patch.RequestedTransport != nil {
			if tr := strings.TrimSpace(*patch.RequestedTransport); pr.RequestedTransport != tr {
				if err := isTransportChangeBlockedForUpdate(pr, tr); err != nil {
					return err
				}
				pr.RequestedTransport, modified = tr, true
				if tr == "" || !strings.EqualFold(tr, strings.TrimSpace(pr.ResolvedTransport)) {
					pr.ResolvedTransport, pr.PendingTransportCreate, pr.TransportCreateAttemptedAt = "", false, ""
					if pr.LastMergeJob != nil && (pr.LastMergeJob.PendingTransportCreate || pr.LastMergeJob.TransportCreateAttemptedAt != "" || pr.LastMergeJob.Phase == "creating_transport") {
						cp := *pr.LastMergeJob
						cp.PendingTransportCreate, cp.TransportCreateAttemptedAt = false, ""
						if cp.Phase == "creating_transport" {
							cp.Phase = "failed"
						}
						pr.LastMergeJob = &cp
					}
				}
			}
		}
		if patch.DependsOn != nil || patch.DependsOnNumber != nil {
			depID, depNum := "", 0
			if patch.DependsOn != nil {
				depID = strings.TrimSpace(*patch.DependsOn)
			}
			if patch.DependsOnNumber != nil {
				depNum = *patch.DependsOnNumber
			}
			if depID == "" && depNum <= 0 {
				modified, pr.DependsOn, pr.DependsOnNumber = modified || pr.DependsOn != "" || pr.DependsOnNumber != 0, "", 0
				pr.Checks = UpsertCheck(pr.Checks, EvaluateStackDependencyCheck(pr, nil, now))
			} else {
				pm, err := tx.GetProfilePRMap(pr.ProfileID)
				if err != nil {
					return err
				}
				parent, err := resolveDependencyWithLookup(pm, pr.ProfileID, pr.ID, depID, depNum, tx.GetPR)
				if err != nil {
					return err
				}
				modified, pr.DependsOn, pr.DependsOnNumber = modified || pr.DependsOn != parent.ID || pr.DependsOnNumber != parent.Number, parent.ID, parent.Number
				pr.Checks = UpsertCheck(pr.Checks, EvaluateStackDependencyCheck(pr, parent, now))
			}
		}
		if modified {
			if err := tx.RevokeGrantIfMatch(pr, "pr_updated", ""); err != nil {
				return err
			}
		}
		pr.UpdatedAt = now
		if modified {
			_, err := tx.SavePRWithVersion(pr)
			return err
		}
		return tx.SavePR(pr)
	})
}

func (m *Manager) Close(ctx context.Context, prID string) (*SapPullRequest, []string, error) {
	return m.closeWithOptions(ctx, prID, nil)
}

func (m *Manager) closeWithOptions(ctx context.Context, prID string, opts *TransitionOptions) (*SapPullRequest, []string, error) {
	var affected []string
	closed, err := m.withPRTx(ctx, prID, func(tx *PublicationTx, pr *SapPullRequest) error {
		if opts != nil {
			if err := validateTransitionOptions(pr, *opts); err != nil {
				return err
			}
		}
		if pr.State == StateCheckpointPending {
			return NewDomainError(ErrCodeInvalidState, fmt.Sprintf("cannot close PR#%d in state %q", pr.Number, pr.State), map[string]any{"prId": pr.ID, "state": pr.State})
		}
		block := ActiveRecoveryBlock(pr)
		closeDec, fErr := fsm.Decide(pr.fsmSnapshot("", false, block, 0, 0), fsm.ClosePRCmd{ExecutionEpoch: pr.ExecutionEpoch, At: m.clock().UTC()})
		if fErr != nil {
			if errors.Is(fErr, fsm.ErrRecoveryBlocked) {
				return NewPendingPublicationError(pr, cmp.Or(block, BuildRecoveryBlockFromPR(pr, m.nowRFC3339())), "close")
			}
			return NewDomainError(ErrCodeInvalidState, fmt.Sprintf("cannot close PR#%d in state %q", pr.Number, pr.State), map[string]any{"prId": pr.ID, "state": pr.State})
		}
		now := m.nowRFC3339()
		pr.State, pr.ClosedAt, pr.UpdatedAt, pr.ActiveJobID, pr.ExecutionEpoch = PrState(closeDec.NextState), now, now, "", closeDec.NextEpoch
		if opts == nil || !opts.SkipGrantRevoke {
			onlyID := ""
			if opts != nil {
				onlyID = opts.RevokeGrantIfID
			}
			if err := tx.RevokeGrantIfMatch(pr, "pr_closed", onlyID); err != nil {
				return err
			}
		}
		if _, err := tx.SavePRWithVersion(pr); err != nil {
			return err
		}
		if _, err := tx.EnqueueOutboxEffects(closeDec.Effects); err != nil {
			return err
		}
		var err error
		affected, err = m.propagateParentTransitionWithPreETagsTx(tx, pr, now, nil, nil, true)
		return err
	})
	return closed, affected, err
}

func validateTransitionOptions(pr *SapPullRequest, o TransitionOptions) error {
	for _, c := range []struct {
		bad bool
		msg string
	}{
		{strings.TrimSpace(o.ActiveJobID) != "" && o.ClearActiveJob, "cannot set both ActiveJobID and ClearActiveJob"},
		{o.RecoveryBlock != nil && o.ClearRecoveryBlock, "cannot set both RecoveryBlock and ClearRecoveryBlock"},
		{o.PendingCheckpoint != nil && o.ClearPendingCheckpoint, "cannot set both PendingCheckpoint and ClearPendingCheckpoint"},
		{strings.TrimSpace(o.ResolvedTransport) != "" && o.ClearResolvedTransport, "cannot set both ResolvedTransport and ClearResolvedTransport"},
	} {
		if c.bad {
			return NewExecutionConflictError(pr, c.msg, nil)
		}
	}
	if o.Guard != nil {
		if err := o.Guard.Validate(pr); err != nil {
			return err
		}
	}
	if reqJob := strings.TrimSpace(o.RequireActiveJobID); reqJob != "" && pr.ActiveJobID != reqJob {
		return NewStaleExecutionError(pr, ExecutionGuard{PrID: pr.ID, Epoch: pr.ExecutionEpoch, JobID: reqJob}, fmt.Sprintf("active job mismatch: expected %q, actual %q", reqJob, pr.ActiveJobID))
	}
	return nil
}

func (m *Manager) TransitionState(ctx context.Context, prID string, targetState PrState, opts TransitionOptions) (*SapPullRequest, []string, error) {
	if !targetState.IsValid() {
		return nil, nil, NewDomainError(ErrCodeInvalidState, fmt.Sprintf("unknown PR state %q", targetState), nil)
	}
	if targetState == StateClosed {
		return m.closeWithOptions(ctx, prID, &opts)
	}
	var affected []string
	pr, err := m.withPRTx(ctx, prID, func(tx *PublicationTx, pr *SapPullRequest) error {
		var e error
		affected, e = m.applyTransitionTx(tx, pr, targetState, opts, m.nowRFC3339())
		return e
	})
	return pr, affected, err
}

func resolveTransportTransitionFields(resolved string, pending bool, attemptedAt string, opts *TransitionOptions) (string, bool, string) {
	if opts == nil {
		return resolved, pending, attemptedAt
	}
	if opts.ClearResolvedTransport {
		resolved = ""
		if opts.PendingTransportCreate != nil && !*opts.PendingTransportCreate && opts.TransportCreateAttemptedAt == nil {
			attemptedAt = ""
		}
	} else if tr := strings.TrimSpace(opts.ResolvedTransport); tr != "" {
		resolved = tr
		if opts.PendingTransportCreate == nil {
			pending = false
		}
	}
	if opts.PendingTransportCreate != nil {
		pending = *opts.PendingTransportCreate
	}
	if opts.TransportCreateAttemptedAt != nil {
		attemptedAt = strings.TrimSpace(*opts.TransportCreateAttemptedAt)
	}
	return resolved, pending, attemptedAt
}

func buildTerminalMergeJobSummary(pr *SapPullRequest, finalJob jobs.BackgroundJob, opts *TransitionOptions, now string) *SapPrMergeJob {
	if pr == nil || !jobs.IsTerminalState(finalJob.State) {
		return nil
	}
	jobID := strings.TrimSpace(finalJob.ID)
	var sum SapPrMergeJob
	sameJob := pr.LastMergeJob != nil && strings.TrimSpace(pr.LastMergeJob.JobID) == jobID
	sameCommit := pr.LastMergeJob != nil && commitMatchesHead(pr, pr.LastMergeJob.CommitOID)
	priorCompleted := 0
	if sameJob {
		sum, priorCompleted = *pr.LastMergeJob, pr.LastMergeJob.CompletedSteps
	} else if sameCommit {
		priorCompleted = pr.LastMergeJob.CompletedSteps
	}
	phase := finalJob.Phase
	if phase == "" {
		if finalJob.State == jobs.StateSucceeded {
			phase = "completed"
		} else {
			phase = "failed"
		}
	}
	var rec *ReconcileReport
	recSum := ""
	if opts != nil && opts.Reconcile != nil {
		rec, recSum = opts.Reconcile, opts.Reconcile.Summary
	}
	sum.JobID, sum.CommitOID, sum.State, sum.Phase, sum.Label = jobID, firstNonEmpty(sum.CommitOID, finalJob.CommitOID, pr.HeadCommitOID), finalJob.State, phase, firstNonEmpty(finalJob.Label, recSum, finalJob.ErrorMessage)
	if finalJob.Kind == jobs.KindPrReconcile && rec != nil {
		if rec.Outcome == "reverted_to_open" {
			sum.CompletedSteps = 0
		} else {
			sum.CompletedSteps = max(priorCompleted, rec.RecordedSteps, finalJob.CompletedSteps)
		}
	} else {
		sum.CompletedSteps = max(sum.CompletedSteps, finalJob.CompletedSteps)
	}
	sum.TotalSteps, sum.Pct, sum.ResumeAttempt, sum.MaxResumeAttempts = cmp.Or(finalJob.TotalSteps, sum.TotalSteps), finalJob.Pct, cmp.Or(finalJob.ResumeAttempt, sum.ResumeAttempt), cmp.Or(finalJob.MaxResumeAttempts, sum.MaxResumeAttempts)
	if finalJob.State == jobs.StateSucceeded {
		sum.Pct = 100
	}
	effRes := strings.TrimSpace(pr.ResolvedTransport)
	effPend := pr.PendingTransportCreate || (effRes == "" && pr.LastMergeJob != nil && pr.LastMergeJob.PendingTransportCreate)
	effAtt := strings.TrimSpace(pr.TransportCreateAttemptedAt)
	if effAtt == "" && pr.LastMergeJob != nil && (sameJob || sameCommit || effPend) {
		effAtt = strings.TrimSpace(pr.LastMergeJob.TransportCreateAttemptedAt)
	}
	effRes, effPend, effAtt = resolveTransportTransitionFields(effRes, effPend, effAtt, opts)
	if tr := firstNonEmpty(effRes, finalJob.CreatedTRKORR); tr != "" {
		sum.Transport = tr
		if isTransportCreatedByPublication(pr, tr) {
			sum.CreatedTransport = tr
		}
	}
	sum.PendingTransportCreate, sum.TransportCreateAttemptedAt, sum.StartedAt, sum.FinishedAt, sum.ErrorCode, sum.ErrorMessage = effPend, effAtt, firstNonEmpty(sum.StartedAt, finalJob.StartedAt), firstNonEmpty(finalJob.FinishedAt, now), strings.TrimSpace(finalJob.ErrorCode), finalJob.ErrorMessage
	return &sum
}

func syncMergeJobSummaryFromTerminalJob(pr *SapPullRequest, finalJob jobs.BackgroundJob, reconcile *ReconcileReport, now string) {
	var opts *TransitionOptions
	if reconcile != nil {
		opts = &TransitionOptions{Reconcile: reconcile}
	}
	if s := buildTerminalMergeJobSummary(pr, finalJob, opts, now); s != nil {
		pr.LastMergeJob = s
	}
}

func (m *Manager) TransitionStateWithJobs(ctx context.Context, prID string, targetState PrState, opts TransitionOptions, jobsToSave []jobs.BackgroundJob, activeJobIDs []string) (*SapPullRequest, []string, error) {
	if !targetState.IsValid() || targetState == StateClosed {
		return nil, nil, NewDomainError(ErrCodeInvalidState, fmt.Sprintf("unsupported atomic job transition target state %q", targetState), nil)
	}
	var affected []string
	pr, err := m.withPRTx(ctx, prID, func(tx *PublicationTx, pr *SapPullRequest) error {
		now, effOpts := m.nowRFC3339(), opts
		if effOpts.MergeJob != nil {
			cp := *effOpts.MergeJob
			if pr.LastMergeJob != nil && pr.LastMergeJob.JobID == cp.JobID {
				cp.StartedAt, cp.PushReportID = firstNonEmpty(cp.StartedAt, pr.LastMergeJob.StartedAt), firstNonEmpty(cp.PushReportID, pr.LastMergeJob.PushReportID)
			}
			effOpts.MergeJob = &cp
		} else {
			for _, j := range jobsToSave {
				if jobs.IsTerminalState(j.State) && j.PrID == pr.ID && (j.Kind == jobs.KindPrMerge || j.Kind == jobs.KindPrReconcile) && ((pr.ActiveJobID != "" && pr.ActiveJobID == j.ID) || (pr.LastMergeJob != nil && pr.LastMergeJob.JobID == j.ID)) {
					effOpts.MergeJob = buildTerminalMergeJobSummary(pr, j, &effOpts, now)
					break
				}
			}
		}
		var e error
		if affected, e = m.applyTransitionTx(tx, pr, targetState, effOpts, now); e != nil {
			return e
		}
		return tx.SaveJobsAndActiveIndex(jobsToSave, activeJobIDs)
	})
	return pr, affected, err
}

func checkNoActivePublicationJobTx(tx *PublicationTx, pr *SapPullRequest, ignoreJobID string, ignoreJobIDs []string, jobsToSave []jobs.BackgroundJob, reconcilePhrase string) error {
	ign := make(map[string]struct{}, len(jobsToSave)+len(ignoreJobIDs)+1)
	add := func(s string) {
		if t := strings.TrimSpace(s); t != "" {
			ign[t] = struct{}{}
		}
	}
	add(ignoreJobID)
	for _, id := range ignoreJobIDs {
		add(id)
	}
	for _, j := range jobsToSave {
		if jobs.IsTerminalState(j.State) {
			add(j.ID)
		}
	}
	activeJob, err := tx.FindActivePRPublicationJob(pr.ID, ign)
	if err != nil || activeJob == nil {
		return err
	}
	msg := fmt.Sprintf("PR#%d already has an active merge job %s", pr.Number, activeJob.ID)
	if activeJob.Kind == jobs.KindPrReconcile {
		msg = fmt.Sprintf("PR#%d %s %s", pr.Number, reconcilePhrase, activeJob.ID)
	}
	return NewDomainError(ErrCodeMergeInProgress, msg, map[string]any{"prId": pr.ID, "jobId": activeJob.ID, "jobKind": string(activeJob.Kind)})
}

func (m *Manager) buildApprovalGrantLocked(ctx context.Context, tx *PublicationTx, pr *SapPullRequest, approvedBy SapPrActor, ttl time.Duration, now time.Time) (*MergeApprovalGrant, error) {
	head := pr.HeadCommit()
	if head == nil {
		return nil, NewDomainError(ErrCodeInvalidState, fmt.Sprintf("PR#%d has no commits to approve", pr.Number), nil)
	}
	digest, err := m.computeEffectiveTargetDigestTx(ctx, tx, pr)
	if err != nil {
		return nil, err
	}
	return &MergeApprovalGrant{
		ID: "grant-" + uuid.NewString(), PrID: pr.ID, CommitOID: head.OID, ContentHash: head.ContentHash,
		EffectiveTargetDigest: digest, ProfileID: pr.ProfileID, ApprovedBy: approvedBy,
		ApprovedAt: now.Format(time.RFC3339Nano), ExpiresAt: now.Add(cmp.Or(ttl, DefaultGrantTTL)).Format(time.RFC3339Nano),
	}, nil
}

func (m *Manager) validateActiveGrantLocked(ctx context.Context, tx *PublicationTx, pr *SapPullRequest, grant *MergeApprovalGrant, expectedID string, requireDigest bool, now time.Time) (*MergeApprovalGrant, error) {
	if err := grant.Validate(pr, now); err != nil {
		return nil, grantInvalidDomainError(pr.ID, grant, err)
	}
	if wantID := strings.TrimSpace(expectedID); wantID != "" && grant.ID != wantID {
		return nil, NewDomainError(ErrCodeGrantInvalid, fmt.Sprintf("approval grant changed during auto-resume for PR#%d (expected %s, actual %s)", pr.Number, wantID, grant.ID), map[string]any{"prId": pr.ID, "expectedGrantId": wantID, "actualGrantId": grant.ID, "reason": "grant_id_mismatch"})
	}
	if strings.TrimSpace(grant.EffectiveTargetDigest) != "" {
		if actualDigest, err := m.computeEffectiveTargetDigestTx(ctx, tx, pr); err != nil {
			return nil, err
		} else if err := grant.ValidateDigest(pr, actualDigest, now); err != nil {
			return nil, grantInvalidDomainError(pr.ID, grant, err)
		}
	} else if requireDigest || len(pr.SyncedTargetFiles) > 0 {
		return nil, NewDomainError(ErrCodeGrantInvalid, fmt.Sprintf("approval grant for PR#%d is missing effectiveTargetDigest", pr.Number), map[string]any{"prId": pr.ID, "grantId": grant.ID, "reason": "missing_effective_target_digest"})
	}
	cp := *grant
	return &cp, nil
}

func (m *Manager) StartMergeAtomic(ctx context.Context, params AtomicMergeStartParams) (*SapPullRequest, *MergeApprovalGrant, error) {
	var committedGrant *MergeApprovalGrant
	committedPR, err := m.withPRTx(ctx, params.PrID, func(tx *PublicationTx, pr *SapPullRequest) error {
		if err := validatePublicationEligibility(pr, params.Request, params.Mode, params.ParentGuard, params.ExpectedGrantID, params.ResumeAttempt); err != nil {
			return err
		}
		if err := checkNoActivePublicationJobTx(tx, pr, params.IgnoreActiveJobID, params.IgnoreActiveJobIDs, params.JobsToSave, "is currently reconciling in job"); err != nil {
			return err
		}
		now := m.clock().UTC()
		nowStr, transOpts := now.Format(time.RFC3339Nano), params.Transition
		var grant *MergeApprovalGrant
		if params.Mode == MergeStartAutoResume {
			activeGrant, err := tx.LoadActiveGrant(pr)
			if err != nil {
				return err
			}
			wantID := strings.TrimSpace(params.ExpectedGrantID)
			if wantID == "" {
				return NewDomainError(ErrCodeGrantInvalid, fmt.Sprintf("approval grant changed during auto-resume for PR#%d", pr.Number), map[string]any{"prId": pr.ID, "reason": "grant_id_mismatch"})
			}
			if grant, err = m.validateActiveGrantLocked(ctx, tx, pr, activeGrant, wantID, true, now); err != nil {
				return err
			}
		} else {
			var err error
			if grant, err = m.buildApprovalGrantLocked(ctx, tx, pr, params.Request.ApprovedBy, params.GrantTTL, now); err != nil {
				return err
			}
			transOpts.IssueGrant = grant
		}
		if len(transOpts.OutboxEffects) == 0 && strings.TrimSpace(transOpts.ActiveJobID) != "" {
			snap := pr.fsmSnapshot(grant.ID, true, nil, max(0, params.ResumeAttempt-1), max(1, params.ResumeAttempt+1))
			snap.HasPendingTransportCreate = false
			cmd := fsm.StartMergeCmd{ExecutionEpoch: pr.ExecutionEpoch, NewJobID: transOpts.ActiveJobID, Mode: fsm.MergeStartMode(params.Mode), ExpectedGrantID: grant.ID, Actor: fsm.Actor{Kind: params.Request.ApprovedBy.Kind, ID: params.Request.ApprovedBy.ID, Name: params.Request.ApprovedBy.Name}, At: now}
			if params.Mode == MergeStartAutoResume && params.ParentGuard != nil {
				cmd.JobID = params.ParentGuard.JobID
			}
			if dec, dErr := fsm.Decide(snap, cmd); dErr == nil {
				transOpts.OutboxEffects = dec.Effects
			}
		}
		transOpts.AttemptMode, transOpts.AttemptOutcome, transOpts.AttemptActor = attemptModeFromMergeStartMode(params.Mode), AttemptOutcomeInProgress, params.Request.ApprovedBy
		if _, err := m.applyTransitionTx(tx, pr, StateMerging, transOpts, nowStr); err != nil {
			return err
		}
		if params.Mode == MergeStartAutoResume && params.ParentGuard != nil && strings.TrimSpace(params.ParentGuard.JobID) != "" {
			if err := tx.MarkPublicationAttemptOutcome(publicationAttemptID(pr.ID, params.ParentGuard.Epoch, params.ParentGuard.JobID), AttemptOutcomeAutoResuming, "resuming", "", "", "", nowStr); err != nil {
				return err
			}
		}
		if err := tx.SaveJobsAndActiveIndex(params.JobsToSave, params.ActiveJobIDs); err != nil {
			return err
		}
		cp := *grant
		committedGrant = &cp
		return nil
	})
	return committedPR, committedGrant, err
}

func (m *Manager) StartReconcileAtomic(ctx context.Context, params AtomicReconcileStartParams) (*SapPullRequest, []jobs.BackgroundJob, error) {
	var markedOrphans []jobs.BackgroundJob
	committedPR, err := m.withPRTx(ctx, params.PrID, func(tx *PublicationTx, pr *SapPullRequest) error {
		if params.ParentGuard != nil {
			if err := params.ParentGuard.Validate(pr); err != nil {
				return err
			}
		}
		if pr.State.IsTerminal() {
			return NewDomainError(ErrCodeInvalidState, fmt.Sprintf("cannot reconcile PR#%d in terminal state %q", pr.Number, pr.State), map[string]any{"prId": pr.ID, "state": pr.State})
		}
		nowStr, activeIDs := m.nowRFC3339(), params.ActiveJobIDs
		if params.MarkOrphansForRecovery {
			newIDs := make(map[string]struct{}, len(params.JobsToSave))
			for _, j := range params.JobsToSave {
				if !jobs.IsTerminalState(j.State) && strings.TrimSpace(j.ID) != "" {
					newIDs[strings.TrimSpace(j.ID)] = struct{}{}
				}
			}
			liveSet, existingLive := make(map[string]struct{}, len(params.ActiveJobIDs)), make(map[string]struct{}, len(params.ActiveJobIDs))
			for _, id := range params.ActiveJobIDs {
				if id = strings.TrimSpace(id); id != "" {
					liveSet[id] = struct{}{}
					if _, isNew := newIDs[id]; !isNew {
						existingLive[id] = struct{}{}
					}
				}
			}
			if aid := strings.TrimSpace(pr.ActiveJobID); aid != "" {
				if _, ok := existingLive[aid]; ok {
					return NewDomainError(ErrCodeMergeInProgress, fmt.Sprintf("PR#%d already has a live active publication job %s", pr.Number, aid), map[string]any{"prId": pr.ID, "jobId": aid})
				}
			}
			for liveID := range existingLive {
				if lj, ok, err := tx.GetJob(liveID); err != nil {
					return err
				} else if ok && lj != nil && !jobs.IsTerminalState(lj.State) && lj.PrID == pr.ID && (lj.Kind == jobs.KindPrMerge || lj.Kind == jobs.KindPrReconcile) {
					return NewDomainError(ErrCodeMergeInProgress, fmt.Sprintf("PR#%d already has a live active publication job %s", pr.Number, lj.ID), map[string]any{"prId": pr.ID, "jobId": lj.ID, "jobKind": string(lj.Kind)})
				}
			}
			var err error
			if markedOrphans, activeIDs, err = tx.MarkPROrphanedJobs(pr.ID, pr.ActiveJobID, liveSet, params.OrphanReason, nowStr); err != nil {
				return err
			}
		} else if err := checkNoActivePublicationJobTx(tx, pr, params.IgnoreActiveJobID, params.IgnoreActiveJobIDs, params.JobsToSave, "is already reconciling in job"); err != nil {
			return err
		}
		recOpts := params.Transition
		recOpts.AttemptMode, recOpts.AttemptOutcome = cmp.Or(recOpts.AttemptMode, AttemptModeReconcile), cmp.Or(recOpts.AttemptOutcome, AttemptOutcomeInProgress)
		if _, err := m.applyTransitionTx(tx, pr, StateReconciling, recOpts, nowStr); err != nil {
			return err
		}
		if params.ParentGuard != nil && strings.TrimSpace(params.ParentGuard.JobID) != "" {
			predCode, predMsg := "", ""
			for _, j := range params.JobsToSave {
				if j.ID == params.ParentGuard.JobID {
					predCode, predMsg = j.ErrorCode, j.ErrorMessage
					break
				}
			}
			if err := tx.MarkPublicationAttemptOutcome(publicationAttemptID(pr.ID, params.ParentGuard.Epoch, params.ParentGuard.JobID), AttemptOutcomeFailed, "reconciling", predCode, predMsg, "", nowStr); err != nil {
				return err
			}
		}
		return tx.SaveJobsAndActiveIndex(params.JobsToSave, activeIDs)
	})
	return committedPR, markedOrphans, err
}

func (m *Manager) CancelPublicationJobAtomic(ctx context.Context, cancelledJob jobs.BackgroundJob, activeJobIDs []string) (*SapPullRequest, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var updatedPR *SapPullRequest
	err := m.store.RunInTx(ctx, func(tx *PublicationTx) error {
		nowStr := m.nowRFC3339()
		if cancelledJob.PrID != "" && (cancelledJob.Kind == jobs.KindPrMerge || cancelledJob.Kind == jobs.KindPrReconcile) {
			if pr, ok, err := tx.GetPR(cancelledJob.PrID); err != nil {
				return err
			} else if ok && pr != nil && !pr.State.IsTerminal() && pr.ActiveJobID == cancelledJob.ID {
				sumMsg := firstNonEmpty(cancelledJob.ErrorMessage, "Публикация отменена.")
				comp, tot, startedAt, tr := cancelledJob.CompletedSteps, cancelledJob.TotalSteps, cancelledJob.StartedAt, pr.ResolvedTransport
				if mj := pr.LastMergeJob; mj != nil {
					comp, tot, startedAt, tr = max(comp, mj.CompletedSteps), max(tot, mj.TotalSteps), firstNonEmpty(mj.StartedAt, startedAt), firstNonEmpty(tr, mj.Transport)
				}
				targetState, phase, attOut, pushID := StateNeedsAttention, "failed", AttemptOutcomeCancelled, ""
				var cancelEffects []fsm.OutboxEffect
				if pr.PendingCheckpoint == nil && (pr.State == StateMerging || pr.State == StateReconciling) {
					if dec, fErr := fsm.Decide(pr.fsmSnapshot("", false, ActiveRecoveryBlock(pr), 0, 0), fsm.CancelJobCmd{ExecutionEpoch: pr.ExecutionEpoch, JobID: cancelledJob.ID, Reason: sumMsg, At: m.clock().UTC()}); fErr == nil {
						targetState, attOut, cancelEffects = PrState(dec.NextState), PublicationAttemptOutcome(dec.AttemptOutcome), dec.Effects
					}
				}
				opts := TransitionOptions{ClearActiveJob: true, RevokeGrantReason: "job_cancelled", AttemptID: publicationAttemptID(pr.ID, pr.ExecutionEpoch, cancelledJob.ID), OutboxEffects: cancelEffects}
				if pr.PendingCheckpoint != nil {
					pend := clonePendingCheckpoint(pr.PendingCheckpoint)
					pend.LastAttemptAt, pend.LastErrorCode, pend.LastError, pend.ConfirmedAt = nowStr, "JOB_CANCELLED", sumMsg, firstNonEmpty(pend.ConfirmedAt, pr.SapConfirmedAt, nowStr)
					targetState, phase, attOut, comp, tot, pushID = StateCheckpointPending, "checkpoint_pending", AttemptOutcomeCheckpointPending, pend.CompletedSteps, pend.TotalSteps, pend.PushReportID
					opts.ClearRecoveryBlock, opts.SapConfirmedAt, opts.PendingCheckpoint = true, pend.ConfirmedAt, pend
					opts.Reconcile = buildCheckpointPendingReconcile(pr, pend, "JOB_CANCELLED", sumMsg, fmt.Sprintf("Запись PR#%d подтверждена в SAP; обновление локальной контрольной точки отменено (%s).", pr.Number, sumMsg), nowStr, false)
				} else {
					opts.Reconcile = &ReconcileReport{Outcome: "needs_attention", CheckedAt: nowStr, CommitOID: pr.HeadCommitOID, RecordedSteps: comp, RemainingSteps: max(0, tot-comp), ConflictReason: "JOB_CANCELLED", Summary: sumMsg}
					opts.RecoveryBlock = PreserveRecoveryBlockForFailure(pr, opts.Reconcile, cancelledJob.ID, "JOB_CANCELLED", nowStr)
				}
				opts.AttemptOutcome = attOut
				opts.MergeJob = &SapPrMergeJob{JobID: cancelledJob.ID, CommitOID: pr.HeadCommitOID, State: jobs.StateFailed, Phase: phase, Label: sumMsg, CompletedSteps: comp, TotalSteps: tot, Transport: tr, CreatedTransport: tr, PendingTransportCreate: pr.PendingTransportCreate, TransportCreateAttemptedAt: pr.TransportCreateAttemptedAt, StartedAt: startedAt, FinishedAt: nowStr, ErrorCode: "JOB_CANCELLED", ErrorMessage: sumMsg, PushReportID: pushID}
				if _, err := m.applyTransitionTx(tx, pr, targetState, opts, nowStr); err != nil {
					return err
				}
				updatedPR = pr
			}
		}
		return tx.SaveJobsAndActiveIndex([]jobs.BackgroundJob{cancelledJob}, activeJobIDs)
	})
	return updatedPR, err
}

func (m *Manager) AcceptPartialSapStateAtomic(ctx context.Context, prID string, guard ExecutionGuard, newBaseFiles map[string][]byte, newBaseETags map[string]string, opts TransitionOptions) (*SapPullRequest, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	pr, err := m.getPRLocked(ctx, prID)
	if err != nil {
		return nil, err
	}
	if err := guard.Validate(pr); err != nil {
		return nil, err
	}
	if pr.State.IsTerminal() {
		return nil, NewDomainError(ErrCodeInvalidState, fmt.Sprintf("cannot accept SAP state for PR#%d in terminal state %q", pr.Number, pr.State), map[string]any{"prId": pr.ID, "state": pr.State})
	}
	shas, err := m.putBlobMap(ctx, newBaseFiles, false, nil)
	if err != nil {
		return nil, err
	}
	opts.Guard, opts.BaseBaselineShas, opts.StepBaseETagUpdates = &guard, shas, newBaseETags
	var out *SapPullRequest
	err = m.store.RunInTx(ctx, func(tx *PublicationTx) error {
		cur, err := requireTxPR(tx, prID)
		if err != nil {
			return err
		}
		if _, err := m.applyTransitionTx(tx, cur, StateOpen, opts, m.nowRFC3339()); err != nil {
			return err
		}
		out = cur
		return nil
	})
	return out, err
}

func collectParentPreMergeETags(parent *SapPullRequest) map[string]map[string]bool {
	if parent == nil {
		return nil
	}
	out := map[string]map[string]bool{}
	add := func(k, v string) {
		if tk, tv := strings.TrimSpace(k), strings.TrimSpace(v); tk != "" && tv != "" {
			if out[tk] == nil {
				out[tk] = map[string]bool{}
			}
			out[tk][tv] = true
		}
	}
	for k, v := range parent.StepBaseETags {
		add(k, v)
	}
	for k, v := range parent.StepExpectedAfterETags {
		add(k, v)
	}
	recStep := func(st MergeStep) {
		if exp := strings.TrimSpace(st.ExpectedETag); exp != "" {
			if mk := stepClassMethodETagKey(st); mk != "" {
				add(mk, exp)
				return
			}
			if p := normalizePRPath(st.Path); p != "" {
				add(p, exp)
			}
			if pk := stepClassPartETagKey(st); pk != "" {
				add(pk, exp)
			} else if st.ObjectKey != "" {
				add(st.ObjectKey, exp)
			}
		}
	}
	for i := range parent.Commits {
		if cs, err := extractCommitStepsDetailed(&parent.Commits[i]); err == nil {
			for _, st := range cs {
				recStep(st)
			}
		}
	}
	for _, st := range ExtractMergeSteps(parent) {
		recStep(st)
	}
	return out
}

func shouldPropagateChildETag(child *SapPullRequest, childExp map[string][]string, parentPre map[string]map[string]bool, key, newETag string) bool {
	pre := parentPre[key]
	checkVal := func(v string) bool {
		v = strings.TrimSpace(v)
		return v == "" || isPlaceholderETag(v) || strings.EqualFold(v, newETag) || (pre != nil && pre[v])
	}
	if len(childExp[key]) == 0 {
		return checkVal(child.StepBaseETags[key]) || len(parentPre) == 0
	}
	return slices.ContainsFunc(childExp[key], checkVal)
}

func (m *Manager) applyTransitionTx(tx *PublicationTx, pr *SapPullRequest, targetState PrState, opts TransitionOptions, now string) ([]string, error) {
	if err := validateTransitionOptions(pr, opts); err != nil {
		return nil, err
	}
	if pr.State.IsTerminal() {
		return nil, NewDomainError(ErrCodeInvalidState, fmt.Sprintf("cannot transition PR#%d from terminal state %q to %q", pr.Number, pr.State, targetState), map[string]any{"prId": pr.ID, "from": pr.State, "to": targetState})
	}
	var parentPre map[string]map[string]bool
	if targetState == StateMerged && len(opts.UpdatedChildETags) > 0 {
		parentPre = collectParentPreMergeETags(pr)
	}
	prevState := pr.State
	pr.State, pr.UpdatedAt = targetState, now
	if opts.AcquireExecutionEpoch {
		pr.ExecutionEpoch++
	}
	mergeTrimmedMap(&pr.BaseBaseline, opts.BaseBaselineShas)
	mergeTrimmedMap(&pr.StepBaseETags, opts.StepBaseETagUpdates)
	if opts.RequestedTransport != nil {
		pr.RequestedTransport = strings.TrimSpace(*opts.RequestedTransport)
	}
	pr.ResolvedTransport, pr.PendingTransportCreate, pr.TransportCreateAttemptedAt = resolveTransportTransitionFields(pr.ResolvedTransport, pr.PendingTransportCreate, pr.TransportCreateAttemptedAt, &opts)
	if opts.TransportCreateAttemptedAt != nil {
		pr.TransportCreateAttemptedAt = *opts.TransportCreateAttemptedAt
	}
	if opts.MergeJob != nil {
		cp := *opts.MergeJob
		pr.LastMergeJob = &cp
	} else if opts.RestoreMergeJob {
		pr.LastMergeJob = nil
	}
	if opts.Reconcile != nil {
		cp := *opts.Reconcile
		pr.LastReconcile = &cp
	}
	if opts.ActiveJobID != "" {
		pr.ActiveJobID = strings.TrimSpace(opts.ActiveJobID)
	}
	if opts.ClearActiveJob {
		pr.ActiveJobID = ""
	}
	assignTrimmed(&pr.SapConfirmedAt, opts.SapConfirmedAt)
	if opts.PendingCheckpoint != nil {
		pr.PendingCheckpoint = clonePendingCheckpoint(opts.PendingCheckpoint)
	} else if opts.ClearPendingCheckpoint || targetState == StateNeedsAttention || targetState == StateOpen {
		pr.PendingCheckpoint = nil
	}
	for _, c := range opts.Checks {
		pr.Checks = UpsertCheck(pr.Checks, c)
	}
	if targetState == StateCheckpointPending || targetState == StateMerged {
		pr.ActiveJobID = ""
		if targetState == StateCheckpointPending && pr.SapConfirmedAt == "" && pr.PendingCheckpoint != nil {
			pr.SapConfirmedAt = firstNonEmpty(pr.PendingCheckpoint.ConfirmedAt, now)
		}
		pr.SapConfirmedAt = firstNonEmpty(pr.SapConfirmedAt, now)
		if opts.MergedBy != nil {
			cp := *opts.MergedBy
			pr.MergedBy = &cp
		}
		if targetState == StateMerged {
			pr.MergedAt, pr.PendingCheckpoint = now, nil
			mergeTrimmedMap(&pr.StepBaseETags, opts.UpdatedChildETags)
		}
	}
	if err := applyRecoveryBlockTransition(pr, targetState, opts, now); err != nil {
		return nil, err
	}
	if opts.IssueGrant != nil {
		if err := tx.SaveGrant(opts.IssueGrant); err != nil {
			return nil, err
		}
		pr.ApprovalGrant = opts.IssueGrant
	} else if !opts.SkipGrantRevoke {
		reason := strings.TrimSpace(opts.RevokeGrantReason)
		if reason == "" && (prevState == StateMerging || prevState == StateReconciling) && targetState != StateMerging && targetState != StateReconciling {
			reason = "exited_" + string(prevState) + "_to_" + string(targetState)
		}
		if reason != "" {
			if err := tx.RevokeGrantIfMatch(pr, reason, opts.RevokeGrantIfID); err != nil {
				return nil, err
			}
		}
	}
	if _, err := tx.SavePRWithVersion(pr); err != nil {
		return nil, err
	}
	if err := dualWriteTransitionAttemptAndReceipts(tx, pr, targetState, opts, now); err != nil {
		return nil, err
	}
	if _, err := tx.EnqueueOutboxEffects(opts.OutboxEffects); err != nil {
		return nil, err
	}
	if targetState != StateMerged {
		return nil, nil
	}
	affected, err := m.propagateParentTransitionWithPreETagsTx(tx, pr, now, opts.UpdatedChildETags, parentPre, true)
	if err != nil || len(affected) == 0 {
		return affected, err
	}
	if !slices.ContainsFunc(opts.OutboxEffects, func(e fsm.OutboxEffect) bool { return e.Kind == fsm.EffectTriggerChildRecheck }) {
		if _, err := tx.EnqueueOutboxEffects([]fsm.OutboxEffect{{
			Kind: fsm.EffectTriggerChildRecheck, IdempotencyKey: fsm.BuildIdempotencyKey(fsm.EffectTriggerChildRecheck, pr.ID, pr.HeadCommitOID, int64(pr.ExecutionEpoch), pr.ExecutionEpoch, fsm.EventKindStepExecution, "merged", "trigger_child_recheck:parent_merged"),
			PRID: pr.ID, CommitOID: pr.HeadCommitOID, ExecutionEpoch: pr.ExecutionEpoch, Action: "trigger_child_recheck:parent_merged", Outcome: "parent_merged", Transport: pr.ResolvedTransport, ChildPRIDs: affected, CreatedAt: m.clock().UTC(),
		}}); err != nil {
			return nil, err
		}
	}
	return affected, nil
}

func (m *Manager) propagateParentTransitionWithPreETagsTx(tx *PublicationTx, parent *SapPullRequest, now string, updatedETags map[string]string, parentPre map[string]map[string]bool, bumpChildVersion bool) ([]string, error) {
	pm, err := tx.GetProfilePRMap(parent.ProfileID)
	if err != nil {
		return nil, err
	}
	var affected []string
	for _, id := range sortedStringKeys(pm) {
		child := pm[id]
		if child == nil || child.DependsOn != parent.ID || child.State.IsTerminal() {
			continue
		}
		child.Checks = UpsertCheck(child.Checks, EvaluateStackDependencyCheck(child, parent, now))
		if parent.State == StateMerged {
			child.BaseEnv = firstNonEmpty(child.BaseEnv, BaseEnvDEV)
			if child.RequestedTransport == InheritParentTransport && strings.TrimSpace(parent.ResolvedTransport) != "" {
				child.ResolvedTransport = strings.TrimSpace(parent.ResolvedTransport)
			}
			if len(updatedETags) > 0 {
				childExp := map[string][]string{}
				for _, st := range ExtractMergeSteps(child) {
					if mk := stepClassMethodETagKey(st); mk != "" {
						childExp[mk] = append(childExp[mk], strings.TrimSpace(st.ExpectedETag))
						continue
					}
					if p := normalizePRPath(st.Path); p != "" {
						childExp[p] = append(childExp[p], strings.TrimSpace(st.ExpectedETag))
					}
					if pk := stepClassPartETagKey(st); pk != "" {
						childExp[pk] = append(childExp[pk], strings.TrimSpace(st.ExpectedETag))
					} else if st.ObjectKey != "" {
						childExp[st.ObjectKey] = append(childExp[st.ObjectKey], strings.TrimSpace(st.ExpectedETag))
					}
				}
				for k, v := range updatedETags {
					if tk, tv := strings.TrimSpace(k), strings.TrimSpace(v); tk != "" && tv != "" && shouldPropagateChildETag(child, childExp, parentPre, tk, tv) {
						if child.StepBaseETags == nil {
							child.StepBaseETags = make(map[string]string, len(updatedETags))
						}
						child.StepBaseETags[tk] = tv
					}
				}
			}
		}
		child.UpdatedAt = now
		if bumpChildVersion {
			if _, err := tx.SavePRWithVersion(child); err != nil {
				return nil, err
			}
		} else if err := tx.SavePR(child); err != nil {
			return nil, err
		}
		affected = append(affected, child.ID)
	}
	sort.Strings(affected)
	return affected, nil
}

func (m *Manager) ComputeStack(ctx context.Context, prID string) (*PullRequestStack, *PullRequestStackMembership, error) {
	pr, err := m.Get(ctx, prID)
	if err != nil {
		return nil, nil, err
	}
	pm, err := m.store.GetProfilePRMap(ctx, pr.ProfileID)
	if err != nil {
		return nil, nil, err
	}
	pm[pr.ID] = pr
	return ComputeStackFromMap(pm, pr.ID)
}

func (m *Manager) DiffPRStats(ctx context.Context, pr *SapPullRequest) (additions, deletions, changedFiles int) {
	if pr == nil {
		return 0, 0, 0
	}
	head := pr.HeadCommit()
	if head == nil {
		return 0, 0, 0
	}
	if len(pr.Commits) == 1 && !head.ReplaceSteps && maps.Equal(head.BeforeFiles, pr.BaseBaseline) {
		return head.Additions, head.Deletions, head.ChangedFiles
	}
	if m == nil {
		return head.Additions, head.Deletions, head.ChangedFiles
	}
	key := prDiffStatsCacheKey{
		prID:            pr.ID,
		headOID:         head.OID,
		updatedAt:       pr.UpdatedAt,
		baseLen:         len(pr.BaseBaseline),
		baseFingerprint: baseBaselineFingerprint(pr.BaseBaseline),
	}
	m.diffStatsMu.RLock()
	cached, ok := m.diffStatsCache[key]
	m.diffStatsMu.RUnlock()
	if ok {
		return cached.additions, cached.deletions, cached.changedFiles
	}
	page, err := DiffFileMaps(ctx, m.blobs, pr.BaseBaseline, head.AfterFiles, 0, 0)
	if err != nil {
		return head.Additions, head.Deletions, head.ChangedFiles
	}
	stats := prDiffStats{additions: page.Additions, deletions: page.Deletions, changedFiles: page.ChangedFiles}
	m.diffStatsMu.Lock()
	if m.diffStatsCache == nil {
		m.diffStatsCache = make(map[prDiffStatsCacheKey]prDiffStats, 64)
	} else if len(m.diffStatsCache) >= maxDiffStatsCacheEntries {
		clear(m.diffStatsCache)
	}
	m.diffStatsCache[key] = stats
	m.diffStatsMu.Unlock()
	return stats.additions, stats.deletions, stats.changedFiles
}

func (m *Manager) DiffPR(ctx context.Context, prID string, offset, limit int) (*DiffPage, error) {
	pr, err := m.Get(ctx, prID)
	if err != nil {
		return nil, err
	}
	var after map[string]string
	if h := pr.HeadCommit(); h != nil {
		after = h.AfterFiles
	}
	return DiffFileMaps(ctx, m.blobs, pr.BaseBaseline, after, offset, limit)
}

func (m *Manager) DiffCommit(ctx context.Context, prID, commitOID string, offset, limit int) (*DiffPage, error) {
	pr, err := m.Get(ctx, prID)
	if err != nil {
		return nil, err
	}
	oid := strings.TrimSpace(commitOID)
	for i := range pr.Commits {
		if pr.Commits[i].OID == oid {
			return DiffFileMaps(ctx, m.blobs, pr.Commits[i].BeforeFiles, pr.Commits[i].AfterFiles, offset, limit)
		}
	}
	return nil, NewDomainError(ErrCodeNotFound, fmt.Sprintf("commit %q not found in PR#%d", oid, pr.Number), map[string]any{"prId": pr.ID, "commitOid": oid})
}

func (m *Manager) AddComment(ctx context.Context, prID string, author SapPrActor, body string) (*SapPrComment, error) {
	text := strings.TrimSpace(body)
	if text == "" {
		return nil, NewDomainError(ErrCodeInvalidState, "comment body is required", nil)
	}
	var cmt SapPrComment
	_, err := m.withPRTx(ctx, prID, func(tx *PublicationTx, pr *SapPullRequest) error {
		now := m.nowRFC3339()
		cmt = SapPrComment{ID: "cmt-" + uuid.NewString(), Kind: "issue-comment", Author: author, Body: text, CreatedAt: now, UpdatedAt: now}
		pr.Comments, pr.UpdatedAt = append(pr.Comments, cmt), now
		return tx.SavePR(pr)
	})
	if err != nil {
		return nil, err
	}
	return &cmt, nil
}

func (m *Manager) CreateReviewThread(ctx context.Context, prID string, req CreateReviewThreadRequest) (*SapPrReviewThread, error) {
	p, body := strings.TrimSpace(req.Path), strings.TrimSpace(req.Body)
	if p == "" || body == "" {
		return nil, NewDomainError(ErrCodeInvalidState, "review thread path and body are required", nil)
	}
	var thr SapPrReviewThread
	_, err := m.withPRTx(ctx, prID, func(tx *PublicationTx, pr *SapPullRequest) error {
		now := m.nowRFC3339()
		thr = SapPrReviewThread{ID: "thr-" + uuid.NewString(), Path: p, Line: req.Line, Side: firstNonEmpty(strings.ToUpper(strings.TrimSpace(req.Side)), "RIGHT"), CommitOID: firstNonEmpty(req.CommitOID, pr.HeadCommitOID), Comments: []SapPrComment{{ID: "cmt-" + uuid.NewString(), Author: req.Author, Body: body, CreatedAt: now, UpdatedAt: now}}, CreatedAt: now, UpdatedAt: now}
		pr.ReviewThreads, pr.UpdatedAt = append(pr.ReviewThreads, thr), now
		return tx.SavePR(pr)
	})
	if err != nil {
		return nil, err
	}
	return &thr, nil
}

func (m *Manager) mutateReviewThread(ctx context.Context, prID, threadID string, fn func(*SapPrReviewThread, string)) (*SapPrReviewThread, error) {
	var out *SapPrReviewThread
	_, err := m.withPRTx(ctx, prID, func(tx *PublicationTx, pr *SapPullRequest) error {
		now, tid := m.nowRFC3339(), strings.TrimSpace(threadID)
		for i := range pr.ReviewThreads {
			if pr.ReviewThreads[i].ID == tid {
				fn(&pr.ReviewThreads[i], now)
				pr.ReviewThreads[i].UpdatedAt, pr.UpdatedAt = now, now
				if err := tx.SavePR(pr); err != nil {
					return err
				}
				cp := pr.ReviewThreads[i]
				out = &cp
				return nil
			}
		}
		return NewDomainError(ErrCodeNotFound, fmt.Sprintf("review thread %q not found", threadID), map[string]any{"threadId": threadID})
	})
	return out, err
}

func (m *Manager) ReplyReviewThread(ctx context.Context, prID, threadID string, author SapPrActor, body string) (*SapPrReviewThread, error) {
	text := strings.TrimSpace(body)
	if text == "" {
		return nil, NewDomainError(ErrCodeInvalidState, "reply body is required", nil)
	}
	return m.mutateReviewThread(ctx, prID, threadID, func(t *SapPrReviewThread, now string) {
		t.Comments = append(t.Comments, SapPrComment{ID: "cmt-" + uuid.NewString(), Author: author, Body: text, CreatedAt: now, UpdatedAt: now})
	})
}

func (m *Manager) ResolveReviewThread(ctx context.Context, prID, threadID string, resolved bool, actor SapPrActor) (*SapPrReviewThread, error) {
	return m.mutateReviewThread(ctx, prID, threadID, func(t *SapPrReviewThread, now string) {
		t.Resolved = resolved
		if resolved {
			a := actor
			t.ResolvedBy, t.ResolvedAt = &a, now
		} else {
			t.ResolvedBy, t.ResolvedAt = nil, ""
		}
	})
}

func (m *Manager) CollectReferencedBlobs(ctx context.Context) (map[string]struct{}, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.store.CollectReferencedBlobs(ctx)
}
func (m *Manager) GarbageCollectBlobs(ctx context.Context, minAge time.Duration) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	refs, err := m.store.CollectReferencedBlobs(ctx)
	if err != nil {
		return 0, err
	}
	return m.blobs.GC(ctx, refs, minAge)
}
func (m *Manager) ReadBlob(ctx context.Context, sha string) ([]byte, error) {
	if strings.TrimSpace(sha) == "" || m.blobs == nil {
		return nil, nil
	}
	return m.blobs.Get(ctx, sha)
}

func (m *Manager) computeEffectiveTargetDigestTx(ctx context.Context, tx *PublicationTx, pr *SapPullRequest) (string, error) {
	return ComputeEffectiveTargetDigest(ctx, pr, func(rctx context.Context, sha string) ([]byte, error) {
		if tx != nil {
			if ps, ok := m.blobs.(*PublicationStore); ok && ps != nil && ps.sq == tx.sqliteStore() {
				return tx.GetBlob(sha)
			}
		}
		if m.blobs == nil {
			return nil, NewDomainError(ErrCodeBlobNotFound, "blob store unavailable", map[string]any{"sha": sha})
		}
		return m.blobs.Get(rctx, sha)
	})
}

func (m *Manager) IssueApprovalGrant(ctx context.Context, prID string, approvedBy SapPrActor, ttl time.Duration) (*MergeApprovalGrant, error) {
	var grant *MergeApprovalGrant
	if _, err := m.withPRTx(ctx, prID, func(tx *PublicationTx, pr *SapPullRequest) error {
		now := m.clock().UTC()
		var err error
		if grant, err = m.buildApprovalGrantLocked(ctx, tx, pr, approvedBy, ttl, now); err != nil {
			return err
		}
		if err := tx.SaveGrant(grant); err != nil {
			return err
		}
		pr.ApprovalGrant, pr.UpdatedAt = grant, now.Format(time.RFC3339Nano)
		return tx.SavePR(pr)
	}); err != nil {
		return nil, err
	}
	cp := *grant
	return &cp, nil
}

func (m *Manager) GetApprovalGrant(ctx context.Context, prID string) (*MergeApprovalGrant, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if g, ok, err := m.store.GetGrant(ctx, prID); err != nil || (ok && g != nil) {
		return g, err
	}
	if pr, ok, err := m.store.GetPR(ctx, prID); err != nil || !ok || pr == nil {
		return nil, err
	} else {
		return pr.ApprovalGrant, nil
	}
}

func (m *Manager) ValidateApprovalGrant(ctx context.Context, prID string) (*MergeApprovalGrant, *SapPullRequest, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	pr, err := m.getPRLocked(ctx, prID)
	if err != nil {
		return nil, nil, err
	}
	grant, err := m.store.LoadActiveGrant(ctx, pr)
	if err != nil {
		return nil, nil, err
	}
	v, err := m.validateActiveGrantLocked(ctx, nil, pr, grant, "", false, m.clock().UTC())
	return v, pr, err
}

func grantInvalidDomainError(prID string, grant *MergeApprovalGrant, err error) *DomainError {
	d := map[string]any{"prId": prID}
	if grant != nil && strings.TrimSpace(grant.ID) != "" {
		d["grantId"] = grant.ID
	}
	var de *DomainError
	if errors.As(err, &de) && de != nil {
		maps.Copy(d, de.Details)
	}
	return NewDomainError(ErrCodeGrantInvalid, err.Error(), d)
}

func (m *Manager) VerifyExecutionGuard(ctx context.Context, guard ExecutionGuard) (*SapPullRequest, error) {
	if strings.TrimSpace(guard.PrID) == "" {
		return nil, NewDomainError(ErrCodeExecutionConflict, "execution guard prId is required", nil)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	pr, err := m.getPRLocked(ctx, guard.PrID)
	if err != nil {
		return nil, err
	}
	return pr, guard.Validate(pr)
}

func (m *Manager) GetPRVersion(ctx context.Context, prID string) (PRVersion, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if ver, ok, err := m.store.GetPRVersion(ctx, prID); err != nil {
		return PRVersion{}, err
	} else if !ok {
		return PRVersion{}, errPRNotFound(prID)
	} else {
		return ver, nil
	}
}

func (m *Manager) SetChecks(ctx context.Context, prID string, checks ...SapPrCheck) (*SapPullRequest, error) {
	return m.withPRTx(ctx, prID, func(tx *PublicationTx, pr *SapPullRequest) error {
		if fresh := FilterChecksForPRHead(pr, checks); len(fresh) > 0 {
			if next, changed := ApplyChecksForPR(pr.Checks, fresh...); changed {
				pr.Checks, pr.UpdatedAt = next, m.nowRFC3339()
				return tx.SavePR(pr)
			}
		}
		return nil
	})
}

func (m *Manager) SetPostAtc(ctx context.Context, prID string, result *SapPrPostAtcResult) (*SapPullRequest, error) {
	return m.withPRTx(ctx, prID, func(tx *PublicationTx, pr *SapPullRequest) error {
		if result != nil && result.PublicationID != "" && result.PublicationID != prID {
			return NewDomainFailure(ErrCodePostAtcStale, "post_atc", failure.EffectNone, failure.RetryNone, "stale publication", nil)
		}
		if result == nil {
			pr.PostAtc = nil
		} else {
			if strings.TrimSpace(result.CommitOID) != "" && strings.TrimSpace(pr.HeadCommitOID) != "" && strings.TrimSpace(result.CommitOID) != strings.TrimSpace(pr.HeadCommitOID) {
				return NewDomainFailure(ErrCodePostAtcStale, "post_atc", failure.EffectNone, failure.RetryNone, fmt.Sprintf("post-ATC result is stale for PR#%d current commit %s", pr.Number, pr.HeadCommitOID), map[string]any{"prId": pr.ID, "resultCommitOid": result.CommitOID, "headCommitOid": pr.HeadCommitOID})
			}
			pr.PostAtc = ClonePostAtcResult(result)
		}
		pr.UpdatedAt = m.nowRFC3339()
		if err := tx.SavePR(pr); err != nil {
			return err
		}
		_, err := m.propagateParentTransitionWithPreETagsTx(tx, pr, pr.UpdatedAt, nil, nil, false)
		return err
	})
}

func upsertAttemptAndReceiptsTx(tx *PublicationTx, pr *SapPullRequest, guard ExecutionGuard, now string, mutateAttempt func(*PublicationAttemptRecord), receipts ...MutationReceiptRecord) error {
	aid := publicationAttemptID(pr.ID, guard.Epoch, guard.JobID)
	rec := buildAttemptRecordFromPR(pr, aid, guard.JobID, AttemptModeInitial, AttemptOutcomeInProgress, nil, SapPrActor{}, now)
	rec.ExecutionEpoch = guard.Epoch
	if mutateAttempt != nil {
		mutateAttempt(&rec)
	}
	if err := tx.UpsertPublicationAttempt(rec); err != nil {
		return err
	}
	for _, r := range receipts {
		r.AttemptID, r.PrID, r.CommitOID, r.UpdatedAt = firstNonEmpty(r.AttemptID, aid), firstNonEmpty(r.PrID, pr.ID), firstNonEmpty(r.CommitOID, pr.HeadCommitOID), firstNonEmpty(r.UpdatedAt, now)
		if err := tx.UpsertMutationReceipt(r); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) setResolvedTransport(ctx context.Context, prID string, guard *ExecutionGuard, trkorr string, updatedJob *jobs.BackgroundJob) (*SapPullRequest, error) {
	return m.withPRTx(ctx, prID, func(tx *PublicationTx, pr *SapPullRequest) error {
		if guard != nil {
			if err := guard.Validate(pr); err != nil {
				return err
			}
		}
		tr := strings.TrimSpace(trkorr)
		pr.ResolvedTransport, pr.UpdatedAt = tr, m.nowRFC3339()
		if tr != "" {
			pr.PendingTransportCreate = false
			if pr.LastMergeJob != nil {
				cp := *pr.LastMergeJob
				cp.Transport, cp.PendingTransportCreate = tr, false
				if isTransportCreatedByPublication(pr, tr) {
					cp.CreatedTransport = tr
				}
				pr.LastMergeJob = &cp
			}
		}
		if err := tx.SavePR(pr); err != nil {
			return err
		}
		if updatedJob != nil {
			if err := tx.SaveJob(*updatedJob); err != nil {
				return err
			}
		}
		if guard != nil && tr != "" {
			var recs []MutationReceiptRecord
			if strings.TrimSpace(pr.RequestedTransport) == NewTransportSentinel {
				cts := CTSEvidence{Outcome: CTSConfirmed, Transport: tr}
				recs = append(recs, MutationReceiptRecord{StepIndex: TransportCreateStepIndex, Operation: "sap_create_transport", Verifiable: true, DispatchState: DispatchStateCompleted, ReconcileOutcome: ReceiptOutcomeConfirmedApplied, CTS: &cts, ReadbackVerified: true, HTTPCalls: 1, CompletedAt: pr.UpdatedAt, UpdatedAt: pr.UpdatedAt})
			}
			return upsertAttemptAndReceiptsTx(tx, pr, *guard, pr.UpdatedAt, func(a *PublicationAttemptRecord) { a.ResolvedTransport, a.PendingTransportCreate = tr, false }, recs...)
		}
		return nil
	})
}

func (m *Manager) setTransportCreateAttemptGuarded(ctx context.Context, prID string, guard ExecutionGuard, pending bool, attemptedAt string) (*SapPullRequest, error) {
	return m.withPRTx(ctx, prID, func(tx *PublicationTx, pr *SapPullRequest) error {
		if err := guard.Validate(pr); err != nil {
			return err
		}
		if pending && strings.TrimSpace(pr.ResolvedTransport) != "" {
			return nil
		}
		now, ts := m.nowRFC3339(), ""
		if pending {
			ts = firstNonEmpty(attemptedAt, now)
		}
		pr.PendingTransportCreate, pr.TransportCreateAttemptedAt, pr.UpdatedAt = pending, ts, now
		if pr.LastMergeJob != nil {
			cp := *pr.LastMergeJob
			if pending {
				cp.Phase = "creating_transport"
			} else if cp.Phase == "creating_transport" {
				cp.Phase = "preflight"
			}
			cp.PendingTransportCreate, cp.TransportCreateAttemptedAt = pending, ts
			pr.LastMergeJob = &cp
		}
		if err := tx.SavePR(pr); err != nil {
			return err
		}
		rec := MutationReceiptRecord{StepIndex: TransportCreateStepIndex, Operation: "sap_create_transport", Verifiable: true, DispatchState: DispatchStateFailedPreDispatch, ReconcileOutcome: ReceiptOutcomeConfirmedNotApplied, CompletedAt: now}
		if pending {
			rec.DispatchState, rec.ReconcileOutcome, rec.DispatchedAt, rec.CompletedAt = DispatchStateDispatched, ReceiptOutcomeUnverified, ts, ""
		}
		return upsertAttemptAndReceiptsTx(tx, pr, guard, now, func(a *PublicationAttemptRecord) {
			if pending {
				a.Phase = "creating_transport"
			}
			a.PendingTransportCreate, a.TransportCreateAttemptedAt = pending, ts
		}, rec)
	})
}

func (m *Manager) RecordMutationReceiptsGuarded(ctx context.Context, prID string, guard ExecutionGuard, receipts ...MutationReceiptRecord) error {
	if len(receipts) == 0 {
		return nil
	}
	_, err := m.withPRTx(ctx, prID, func(tx *PublicationTx, pr *SapPullRequest) error {
		if err := guard.Validate(pr); err != nil {
			return err
		}
		return upsertAttemptAndReceiptsTx(tx, pr, guard, m.nowRFC3339(), nil, receipts...)
	})
	return err
}

func (m *Manager) setMergeJobSummary(ctx context.Context, prID string, guard *ExecutionGuard, activeJobID string, summary *SapPrMergeJob, receipt *MutationReceiptRecord, promotedETags map[string]string) (*SapPullRequest, error) {
	return m.withPRTx(ctx, prID, func(tx *PublicationTx, pr *SapPullRequest) error {
		if guard != nil {
			if err := guard.Validate(pr); err != nil {
				return err
			}
		}
		if guard == nil || strings.TrimSpace(activeJobID) != "" {
			pr.ActiveJobID = strings.TrimSpace(activeJobID)
		}
		if summary != nil {
			cp := *summary
			pr.LastMergeJob = &cp
		}
		if len(promotedETags) > 0 {
			mergeTrimmedMap(&pr.StepBaseETags, promotedETags)
		} else if receipt != nil && receipt.ReconcileOutcome == ReceiptOutcomeConfirmedApplied && strings.TrimSpace(receipt.ActualETag) != "" {
			if pr.StepBaseETags == nil {
				pr.StepBaseETags = make(map[string]string, 2)
			}
			if m := strings.ToUpper(strings.TrimSpace(receipt.Method)); m != "" {
				if objKey := firstNonEmpty(receipt.ObjectKey, CanonicalObjectKey(receipt.ObjectType, receipt.ObjectName)); objKey != "" && !isPlaceholderETag(receipt.ActualETag) {
					pr.StepBaseETags[objKey+":method:"+m] = strings.TrimSpace(receipt.ActualETag)
				}
			} else {
				recordStepETagEntries(pr.StepBaseETags, MergeStep{ObjectKey: receipt.ObjectKey, ObjectType: receipt.ObjectType, ObjectName: receipt.ObjectName, Path: receipt.Path}, receipt.ActualETag)
			}
		}
		pr.UpdatedAt = m.nowRFC3339()
		if err := tx.SavePR(pr); err != nil {
			return err
		}
		if guard != nil {
			var recs []MutationReceiptRecord
			if receipt != nil {
				recs = append(recs, *receipt)
			}
			return upsertAttemptAndReceiptsTx(tx, pr, *guard, pr.UpdatedAt, nil, recs...)
		}
		return nil
	})
}

func (m *Manager) recordPushReportID(ctx context.Context, prID, jobID, reportID string, markPendingCheckpoint bool) (*SapPullRequest, error) {
	rid, jid := strings.TrimSpace(reportID), strings.TrimSpace(jobID)
	if !markPendingCheckpoint && (rid == "" || jid == "") {
		return nil, nil
	}
	var updated *SapPullRequest
	_, err := m.runPRTx(ctx, prID, false, func(tx *PublicationTx, pr *SapPullRequest) error {
		changed := false
		if markPendingCheckpoint && pr.PendingCheckpoint != nil {
			if !pr.PendingCheckpoint.PushReported {
				pr.PendingCheckpoint.PushReported, changed = true, true
			}
			if rid != "" && pr.PendingCheckpoint.PushReportID != rid {
				pr.PendingCheckpoint.PushReportID, changed = rid, true
			}
		}
		if rid != "" && jid != "" && pr.LastMergeJob != nil && pr.LastMergeJob.JobID == jid && (!markPendingCheckpoint || pr.LastMergeJob.PushReportID != rid) {
			pr.LastMergeJob.PushReportID, changed = rid, true
		}
		if !changed {
			if markPendingCheckpoint {
				updated = pr
			}
			return nil
		}
		pr.UpdatedAt = m.nowRFC3339()
		if err := tx.SavePR(pr); err != nil {
			return err
		}
		updated = pr
		if rid != "" && jid != "" {
			return tx.UpdatePublicationAttemptPushReport(publicationAttemptID(pr.ID, pr.ExecutionEpoch, jid), rid, pr.UpdatedAt)
		}
		return nil
	})
	return updated, err
}
func (m *Manager) SetMergeJobPushReportID(ctx context.Context, prID, jobID, reportID string) (*SapPullRequest, error) {
	return m.recordPushReportID(ctx, prID, jobID, reportID, false)
}

func (m *Manager) SetReviewDecision(ctx context.Context, prID, decision string, author SapPrActor, body string) (*SapPullRequest, *SapPrComment, error) {
	var added *SapPrComment
	updated, err := m.withPRTx(ctx, prID, func(tx *PublicationTx, pr *SapPullRequest) error {
		now := m.nowRFC3339()
		assignTrimmed(&pr.ReviewDecision, decision)
		if text := strings.TrimSpace(body); text != "" {
			cmt := SapPrComment{ID: "cmt-" + uuid.NewString(), Kind: "review", Author: author, Body: text, ReviewState: pr.ReviewDecision, CreatedAt: now, UpdatedAt: now}
			pr.Comments, added = append(pr.Comments, cmt), &cmt
		}
		pr.UpdatedAt = now
		return tx.SavePR(pr)
	})
	return updated, added, err
}

func clearStaleSourceEvidence(pr *SapPullRequest) {
	if pr.State == StateMerging {
		return
	}
	if pr.LastMergeJob != nil && pr.LastMergeJob.CompletedSteps == 0 && (IsStaleSourceReason(pr.LastMergeJob.ErrorCode) || IsStaleSourceReason(pr.LastMergeJob.ErrorMessage)) {
		cp := *pr.LastMergeJob
		cp.ErrorCode, cp.ErrorMessage = "", ""
		if cp.Phase == "failed" {
			cp.Phase, cp.Label = "", ""
		}
		pr.LastMergeJob = &cp
	}
	if pr.LastReconcile != nil && (IsStaleSourceReason(pr.LastReconcile.ConflictReason) || IsStaleSourceReason(pr.LastReconcile.Summary)) {
		if pr.State == StateNeedsAttention {
			pr.State = StateOpen
		}
		pr.LastReconcile = nil
	}
}

func validateBaselineSyncState(pr *SapPullRequest) error {
	if pr.State.IsTerminal() || pr.State == StateReconciling || pr.State == StateCheckpointPending {
		return NewDomainError(ErrCodeInvalidState, fmt.Sprintf("Нельзя синхронизировать baseline для PR#%d в состоянии %q.", pr.Number, pr.State), map[string]any{"prId": pr.ID, "state": pr.State})
	}
	return nil
}

func (m *Manager) SyncBaseline(ctx context.Context, prID string, newETags map[string]string) (*SapPullRequest, error) {
	return m.withPRTx(ctx, prID, func(tx *PublicationTx, pr *SapPullRequest) error {
		if err := validateBaselineSyncState(pr); err != nil {
			return err
		}
		canReset := CanResetRecoveryAfterBaselineSync(pr)
		if !canReset && ActiveRecoveryBlock(pr) != nil {
			return nil
		}
		mergeTrimmedMap(&pr.StepBaseETags, newETags)
		if canReset {
			clearStaleSourceEvidence(pr)
		}
		if len(pr.SyncedTargetFiles) > 0 {
			if err := tx.RevokeGrantIfMatch(pr, "baseline_synced_target_cleared", ""); err != nil {
				return err
			}
		}
		pr.SyncedTargetFiles = nil
		now := m.nowRFC3339()
		for _, c := range pr.Checks {
			if stale, _ := c.Details["stale"].(bool); c.Kind == CheckKindPreflightEtag && c.Status == CheckStatusFailure && (IsStaleSourceReason(c.Reason) || stale || IsStaleSourceReason(c.Summary)) {
				pr.Checks = UpsertCheck(pr.Checks, SapPrCheck{Kind: CheckKindPreflightEtag, Status: CheckStatusPending, Summary: "Ожидает повторной проверки после синхронизации baseline", CommitOID: pr.HeadCommitOID, UpdatedAt: now})
				break
			}
		}
		pr.UpdatedAt = now
		_, err := tx.SavePRWithVersion(pr)
		return err
	})
}

func (m *Manager) AutoSyncBaseline(ctx context.Context, prID string, newBaseFiles, newTargetFiles map[string][]byte, newETags map[string]string) (*SapPullRequest, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	pr, err := m.getPRLocked(ctx, prID)
	if err != nil {
		return nil, err
	}
	if err := validateBaselineSyncState(pr); err != nil {
		return nil, err
	}
	canReset := CanResetRecoveryAfterBaselineSync(pr)
	if !canReset && ActiveRecoveryBlock(pr) != nil {
		return pr, nil
	}
	activeGrant, err := m.store.LoadActiveGrant(ctx, pr)
	if err != nil {
		return nil, err
	}
	revokeGrant := func(reason string) error {
		return m.store.RunInTx(ctx, func(tx *PublicationTx) error {
			cur, err := requireTxPR(tx, prID)
			if err != nil {
				return err
			}
			if err := tx.RevokeGrantIfMatch(cur, reason, activeGrant.ID); err != nil {
				return err
			}
			cur.UpdatedAt = m.nowRFC3339()
			return tx.SavePR(cur)
		})
	}
	if activeGrant != nil && !activeGrant.Revoked {
		beforeDigest, err := m.computeEffectiveTargetDigestTx(ctx, nil, pr)
		if err != nil {
			return nil, err
		}
		if want := strings.TrimSpace(activeGrant.EffectiveTargetDigest); want != "" && beforeDigest != want {
			if err := revokeGrant("effective_target_digest_mismatch"); err != nil {
				return nil, err
			}
			return nil, NewDomainError(ErrCodeGrantInvalid, "Согласованное содержимое публикации изменилось: требуется повторное одобрение.", map[string]any{"prId": pr.ID, "grantId": activeGrant.ID, "reason": "effective_target_digest_mismatch", "expectedDigest": want, "actualDigest": beforeDigest})
		}
		cand, overlay, changedPaths := buildAutoSyncCandidate(pr, newBaseFiles, newTargetFiles)
		afterDigest, err := ComputeEffectiveTargetDigest(ctx, cand, func(rctx context.Context, sha string) ([]byte, error) {
			if data, ok := overlay[sha]; ok {
				return slices.Clone(data), nil
			}
			if m.blobs == nil {
				return nil, NewDomainError(ErrCodeBlobNotFound, "blob store unavailable", map[string]any{"sha": sha})
			}
			return m.blobs.Get(rctx, sha)
		})
		if err != nil {
			return nil, err
		}
		expDigest := firstNonEmpty(activeGrant.EffectiveTargetDigest, beforeDigest)
		if afterDigest != beforeDigest || afterDigest != expDigest {
			if err := revokeGrant("effective_target_changed_during_autosync"); err != nil {
				return nil, err
			}
			d := map[string]any{"prId": pr.ID, "grantId": activeGrant.ID, "reason": "effective_target_changed_during_autosync", "expectedDigest": expDigest, "actualDigest": afterDigest}
			if len(changedPaths) > 0 {
				d["changedPaths"] = changedPaths
			}
			return nil, NewDomainError(ErrCodeGrantInvalid, "Автосинхронизация изменила текст целевого кода под прежним одобрением: прежний grant отозван, требуется повторное одобрение.", d)
		}
		newTargetFiles = nil
	}
	baseSHAs, err := m.putBlobMap(ctx, newBaseFiles, true, nil)
	if err != nil {
		return nil, err
	}
	targetSHAs, err := m.putBlobMap(ctx, newTargetFiles, true, nil)
	if err != nil {
		return nil, err
	}
	var updated *SapPullRequest
	err = m.store.RunInTx(ctx, func(tx *PublicationTx) error {
		cur, err := requireTxPR(tx, prID)
		if err != nil {
			return err
		}
		if len(baseSHAs) > 0 {
			cur.BaseBaseline = normalizeStringMapKeysSorted(cur.BaseBaseline)
			mergeTrimmedMap(&cur.BaseBaseline, baseSHAs)
		}
		if len(targetSHAs) > 0 {
			cur.SyncedTargetFiles = normalizeStringMapKeysSorted(cur.SyncedTargetFiles)
			mergeTrimmedMap(&cur.SyncedTargetFiles, targetSHAs)
		}
		mergeTrimmedMap(&cur.StepBaseETags, newETags)
		if canReset {
			clearStaleSourceEvidence(cur)
		}
		cur.UpdatedAt = m.nowRFC3339()
		if _, err := tx.SavePRWithVersion(cur); err != nil {
			return err
		}
		updated = cur
		return nil
	})
	return updated, err
}

func normalizeStringMapKeysSorted(in map[string]string) map[string]string {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]string, len(in))
	for _, k := range sortedStringKeys(in) {
		if np, v := normalizePRPath(k), strings.TrimSpace(in[k]); np != "" && v != "" {
			out[np] = v
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func buildAutoSyncCandidate(pr *SapPullRequest, newBaseFiles, newTargetFiles map[string][]byte) (*SapPullRequest, map[string][]byte, []string) {
	cand, overlay, changed := *pr, make(map[string][]byte, len(newBaseFiles)+len(newTargetFiles)), map[string]struct{}{}
	apply := func(orig map[string]string, inc map[string][]byte) map[string]string {
		if len(inc) == 0 {
			return orig
		}
		cp := normalizeStringMapKeysSorted(orig)
		if cp == nil {
			cp = make(map[string]string, len(inc))
		}
		for _, p := range sortedStringKeys(inc) {
			if np := normalizePRPath(p); np != "" {
				sha := sha256Hex(inc[p])
				overlay[sha] = inc[p]
				if cp[np] != sha {
					changed[np] = struct{}{}
				}
				cp[np] = sha
			}
		}
		return cp
	}
	cand.BaseBaseline, cand.SyncedTargetFiles = apply(pr.BaseBaseline, newBaseFiles), apply(pr.SyncedTargetFiles, newTargetFiles)
	return &cand, overlay, sortedStringKeys(changed)
}

func (m *Manager) ListByStates(ctx context.Context, states ...PrState) ([]*SapPullRequest, error) {
	if len(states) == 0 {
		return nil, nil
	}
	wanted, allActive := make(map[PrState]struct{}, len(states)), true
	for _, s := range states {
		wanted[s], allActive = struct{}{}, allActive && s.IsActive()
	}
	var all []*SapPullRequest
	var err error
	if allActive {
		all, err = m.store.ListActivePRsByStates(ctx, states...)
	} else {
		all, err = m.store.ListAllPRs(ctx)
	}
	if err != nil {
		return nil, err
	}
	var out []*SapPullRequest
	for _, pr := range all {
		if _, ok := wanted[pr.State]; ok {
			out = append(out, pr)
		}
	}
	slices.SortFunc(out, func(a, b *SapPullRequest) int {
		return cmp.Or(cmp.Compare(a.Number, b.Number), cmp.Compare(a.ID, b.ID))
	})
	return out, nil
}
