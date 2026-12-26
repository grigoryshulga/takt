package engine

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/jobs"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sappr"
	"sap-ade-sidecar/internal/store"
)

const (
	workGroupKeyPrefix     = "work-group-v1-"
	auditDeliveryKeyPrefix = "audit-delivery-v1-"
)

type WorkOwnerRecord struct {
	WorkID                string `json:"workId"`
	OwnerThreadID         string `json:"ownerThreadId"`
	PreviousOwnerThreadID string `json:"previousOwnerThreadId,omitempty"`
	WorkspaceID           string `json:"workspaceId"`
	ProfileID             string `json:"profileId"`
	ActiveEnv             string `json:"activeEnv"`
	RouteFingerprint      string `json:"routeFingerprint"`
	GroupVersion          int64  `json:"groupVersion"`
	AssignedBy            string `json:"assignedBy"`
	AssignedAt            string `json:"assignedAt"`
	AuditEventID          string `json:"auditEventId"`
}

type LegacyWorkGroupRecord struct {
	WorkID           string   `json:"workId"`
	WorkspaceID      string   `json:"workspaceId"`
	ProjectID        string   `json:"projectId,omitempty"`
	ProfileID        string   `json:"profileId"`
	ActiveEnv        string   `json:"activeEnv,omitempty"`
	RouteFingerprint string   `json:"routeFingerprint,omitempty"`
	GroupVersion     int64    `json:"groupVersion"`
	PrIDs            []string `json:"prIds,omitempty"`
	PlanIDs          []string `json:"planIds,omitempty"`
	JobIDs           []string `json:"jobIds,omitempty"`
	Transports       []string `json:"transports,omitempty"`
	CandidateThreads []string `json:"candidateThreads,omitempty"`
	TargetUnknown    bool     `json:"targetUnknown,omitempty"`
	UpdatedAt        string   `json:"updatedAt,omitempty"`
}

type AuditDeliveryRecord struct {
	AuditEventID string           `json:"auditEventId"`
	Event        store.AuditEvent `json:"event"`
	Delivered    bool             `json:"delivered,omitempty"`
	CreatedAt    string           `json:"createdAt"`
}

type AssignOwnerResult struct {
	WorkID        string `json:"workId"`
	OwnerThreadID string `json:"ownerThreadId"`
}

type assignOwnerRequest struct {
	ThreadID, WorkID, OwnerThreadID string
}

func storeErr(cause string) error {
	return bindingError(ErrCodeBindingStoreError, msgBindingStoreError, map[string]any{"cause": cause})
}
func decodeKVJSON[T any](raw json.RawMessage, found bool, err error, corruptCause string) (rec T, ok bool, rerr error) {
	if err != nil {
		return rec, false, storeErr("store_read_error")
	}
	if !found || len(raw) == 0 {
		return rec, false, nil
	}
	if json.Unmarshal(raw, &rec) != nil {
		var zero T
		return zero, false, storeErr(corruptCause)
	}
	return rec, true, nil
}
func loadKVJSONInTx[T any](tx store.KVTx, key, corruptCause string) (T, bool, error) {
	raw, found, err := tx.Get(key)
	return decodeKVJSON[T](raw, found, err, corruptCause)
}
func loadKVJSON[T any](ctx context.Context, kv store.KVStore, key, corruptCause string) (T, bool, error) {
	var zero T
	if kv == nil {
		return zero, false, nil
	}
	raw, found, err := kv.Get(ctx, key)
	return decodeKVJSON[T](raw, found, err, corruptCause)
}
func saveKVJSONInTx(tx store.KVTx, key string, v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return storeErr("marshal_error")
	}
	if tx.Set(key, raw) != nil {
		return storeErr("store_write_error")
	}
	return nil
}
func loadWorkOwnerInTx(tx store.KVTx, workID string) (WorkOwnerRecord, bool, error) {
	return loadKVJSONInTx[WorkOwnerRecord](tx, canonical.WorkOwnerKey(workID), "corrupted_owner")
}
func loadWorkGroupInTx(tx store.KVTx, workID string) (LegacyWorkGroupRecord, bool, error) {
	return loadKVJSONInTx[LegacyWorkGroupRecord](tx, canonical.WorkGroupKey(workID), "corrupted_group")
}
func (e *Engine) loadWorkOwner(ctx context.Context, workID string) (WorkOwnerRecord, bool, error) {
	if strings.TrimSpace(workID) == "" {
		return WorkOwnerRecord{}, false, nil
	}
	return loadKVJSON[WorkOwnerRecord](ctx, e.kv, canonical.WorkOwnerKey(workID), "corrupted_owner")
}
func (e *Engine) loadWorkGroup(ctx context.Context, workID string) (LegacyWorkGroupRecord, bool, error) {
	if strings.TrimSpace(workID) == "" {
		return LegacyWorkGroupRecord{}, false, nil
	}
	return loadKVJSON[LegacyWorkGroupRecord](ctx, e.kv, canonical.WorkGroupKey(workID), "corrupted_group")
}
func (e *Engine) isThreadAvailable(ctx context.Context, threadID string) (*ThreadInfo, bool) {
	if strings.TrimSpace(threadID) == "" {
		return nil, false
	}
	if e.threads == nil {
		return &ThreadInfo{ID: threadID, Alive: true}, true
	}
	ti, err := e.threads.GetThread(ctx, threadID)
	return ti, err == nil && ti != nil && ti.Alive && !ti.Archived
}
func hasUnresolvedLegacyGroupInTx(tx store.KVTx, workspaceID, profileID string) (bool, error) {
	wsID, profID := strings.TrimSpace(workspaceID), strings.TrimSpace(profileID)
	if wsID == "" || profID == "" {
		return false, nil
	}
	keys, err := tx.Keys()
	if err != nil {
		return false, storeErr("store_read_error")
	}
	for _, k := range keys {
		if !strings.HasPrefix(k, workGroupKeyPrefix) {
			continue
		}
		g, found, gerr := loadKVJSONInTx[LegacyWorkGroupRecord](tx, k, "corrupted_group")
		if gerr != nil {
			return false, gerr
		}
		if !found || g.WorkspaceID != wsID || g.ProfileID != profID {
			continue
		}
		if _, hasOwner, oerr := loadWorkOwnerInTx(tx, g.WorkID); oerr != nil {
			return false, oerr
		} else if !hasOwner {
			return true, nil
		}
	}
	return false, nil
}

type legacyOwnershipIndex struct {
	ownerRequired, ownerUnavailable                             bool
	assignedPRs, assignedJobs, assignedPlans, assignedWSProfile map[string]string
	ownerWorkspaces, ownerTransports                            []string
}

func (idx *legacyOwnershipIndex) ownerFor(byID map[string]string, id, wsID, profileID string) (string, bool) {
	if idx == nil {
		return "", false
	}
	if owner, ok := byID[strings.TrimSpace(id)]; ok {
		return owner, true
	}
	if wsID != "" && profileID != "" {
		owner, ok := idx.assignedWSProfile[wsID+"\x00"+profileID]
		return owner, ok
	}
	return "", false
}
func (idx *legacyOwnershipIndex) ownerForPR(id, wsID, profID string) (string, bool) {
	return idx.ownerFor(idx.assignedPRs, id, wsID, profID)
}
func (idx *legacyOwnershipIndex) ownerForJob(id, wsID, profID string) (string, bool) {
	return idx.ownerFor(idx.assignedJobs, id, wsID, profID)
}
func assignIDsToOwner(dst map[string]string, ids []string, owner string) {
	for _, id := range ids {
		if t := strings.TrimSpace(id); t != "" {
			dst[t] = owner
		}
	}
}
func (e *Engine) checkLegacyOwnershipBlockers(ctx context.Context, threadID, sourceWS, sourceProfileID string) (legacyOwnershipIndex, error) {
	idx := legacyOwnershipIndex{
		assignedPRs: map[string]string{}, assignedJobs: map[string]string{},
		assignedPlans: map[string]string{}, assignedWSProfile: map[string]string{},
	}
	if e.kv == nil {
		return idx, nil
	}
	keys, err := e.kv.Keys(ctx)
	if err != nil {
		return idx, storeErr("store_read_error")
	}
	for _, k := range keys {
		if !strings.HasPrefix(k, workGroupKeyPrefix) {
			continue
		}
		g, found, gerr := loadKVJSON[LegacyWorkGroupRecord](ctx, e.kv, k, "corrupted_group")
		if gerr != nil {
			return idx, gerr
		}
		if !found {
			continue
		}
		matchesSource := sourceWS != "" && sourceProfileID != "" && g.WorkspaceID == sourceWS && g.ProfileID == sourceProfileID
		appliesToThread := slices.Contains(g.CandidateThreads, threadID) || (len(g.CandidateThreads) == 0 && matchesSource)
		owner, hasOwner, oerr := e.loadWorkOwner(ctx, g.WorkID)
		if oerr != nil {
			return idx, oerr
		}
		if !hasOwner {
			if appliesToThread {
				idx.ownerRequired = true
			}
			continue
		}
		if _, alive := e.isThreadAvailable(ctx, owner.OwnerThreadID); !alive {
			if owner.OwnerThreadID == threadID || appliesToThread {
				idx.ownerUnavailable = true
			}
			continue
		}
		assignIDsToOwner(idx.assignedPRs, g.PrIDs, owner.OwnerThreadID)
		assignIDsToOwner(idx.assignedJobs, g.JobIDs, owner.OwnerThreadID)
		assignIDsToOwner(idx.assignedPlans, g.PlanIDs, owner.OwnerThreadID)
		if len(g.PrIDs) == 0 && len(g.JobIDs) == 0 && len(g.PlanIDs) == 0 && g.WorkspaceID != "" && g.ProfileID != "" {
			idx.assignedWSProfile[g.WorkspaceID+"\x00"+g.ProfileID] = owner.OwnerThreadID
		}
		if owner.OwnerThreadID == threadID {
			if g.WorkspaceID != "" && !slices.Contains(idx.ownerWorkspaces, g.WorkspaceID) {
				idx.ownerWorkspaces = append(idx.ownerWorkspaces, g.WorkspaceID)
			}
			idx.ownerTransports = append(idx.ownerTransports, g.Transports...)
		}
	}
	return idx, nil
}
func parseStrictAssignOwnerParams(raw json.RawMessage) (assignOwnerRequest, error) {
	rawMap, err := parseStrictJSONMap(raw, msgInvalidAssignParamsUI, "threadId", "workId", "ownerThreadId")
	if err != nil {
		return assignOwnerRequest{}, err
	}
	th, ok1 := parseStrictOpaqueString(rawMap, "threadId")
	wk, ok2 := parseStrictOpaqueString(rawMap, "workId")
	ow, ok3 := parseStrictOpaqueString(rawMap, "ownerThreadId")
	if !ok1 || !ok2 || !ok3 {
		return assignOwnerRequest{}, bindingError(ErrCodeInvalidBindingParams, msgInvalidAssignParamsUI, nil)
	}
	return assignOwnerRequest{ThreadID: th, WorkID: wk, OwnerThreadID: ow}, nil
}
func matchesGroupIDs(id, profileID string, ids []string, groupProfileID string) bool {
	if len(ids) > 0 {
		return slices.Contains(ids, id)
	}
	return groupProfileID == "" || profileID == groupProfileID
}
func (e *Engine) isWorkGroupBusy(ctx context.Context, g LegacyWorkGroupRecord) (bool, error) {
	unk := bindingError(ErrCodeBindingStateUnknown, msgBindingStateUnknown, nil)
	if e.prMgr != nil {
		prs, err := e.prMgr.List(ctx, sappr.ListFilter{WorkspaceID: g.WorkspaceID})
		if err != nil {
			return false, unk
		}
		if slices.ContainsFunc(prs, func(pr *sappr.SapPullRequest) bool {
			return pr != nil && matchesGroupIDs(pr.ID, pr.ProfileID, g.PrIDs, g.ProfileID) && (pr.State == sappr.StateMerging || pr.State == sappr.StateReconciling)
		}) {
			return true, nil
		}
	}
	if e.jobRunner != nil {
		list, err := e.jobRunner.List(ctx, jobs.ListFilter{WorkspaceID: g.WorkspaceID})
		if err != nil {
			return false, unk
		}
		if slices.ContainsFunc(list, func(j jobs.BackgroundJob) bool {
			return !jobs.IsTerminalState(j.State) && matchesGroupIDs(j.ID, j.ProfileID, g.JobIDs, g.ProfileID) && (j.State == jobs.StateRunning || j.State == jobs.StateQueued)
		}) {
			return true, nil
		}
	}
	return false, nil
}
func (e *Engine) buildSanitizedAssignAuditEvent(auditEventID string, caller *protocol.RpcCaller, threadID, workID, prevOwner, newOwner, profileID, env, outcome, errorCode, errorMsg string) store.AuditEvent {
	surface, decision, auditOutcome := "", "allow", "ok"
	if caller != nil {
		surface = strings.TrimSpace(caller.Surface)
	}
	if outcome != "success" {
		decision, auditOutcome = "deny", "denied"
	}
	meta := map[string]any{
		"auditEventId": auditEventID, "clientType": surface, "workId": workID,
		"ownerThreadId": newOwner, "serverTime": e.bindingNow().UTC().Format(time.RFC3339Nano),
	}
	setIfNonEmpty(meta, "previousOwnerThreadId", prevOwner)
	setIfNonEmpty(meta, "targetProfileId", profileID)
	return store.SanitizeAuditEvent(store.AuditEventDraft{
		Actor: "human", Kind: "binding.assignOwner", ThreadID: threadID, Env: env,
		Tool: "sap.binding.assignOwner", Operation: "assignOwner",
		Decision: decision, Outcome: auditOutcome, ErrorCode: errorCode, ErrorMessage: errorMsg, Metadata: meta,
	}, store.SanitizeOptions{})
}
func (e *Engine) recordAssignOwnerRefusalAudit(ctx context.Context, caller *protocol.RpcCaller, threadID, workID, ownerThreadID, code, msg string) {
	if e.audit != nil {
		_ = e.audit.RecordSanitized(ctx, e.buildSanitizedAssignAuditEvent("aud-"+uuid.NewString(), caller, threadID, workID, "", ownerThreadID, "", "", "denied", code, msg))
	}
}
func (e *Engine) drainAuditDelivery(ctx context.Context, rec AuditDeliveryRecord) {
	if e == nil || e.kv == nil || e.audit == nil || rec.AuditEventID == "" {
		return
	}
	key := canonical.AuditDeliveryKey(rec.AuditEventID)
	if cur, found, err := loadKVJSON[AuditDeliveryRecord](ctx, e.kv, key, "corrupted_audit"); err == nil && found && cur.Delivered {
		return
	}
	if e.audit.RecordSanitized(ctx, rec.Event) != nil {
		return
	}
	_ = store.RunInTx(ctx, e.kv, func(tx store.KVTx) error {
		cur, found, err := loadKVJSONInTx[AuditDeliveryRecord](tx, key, "corrupted_audit")
		if err != nil || !found || cur.Delivered {
			return err
		}
		cur.Delivered = true
		return saveKVJSONInTx(tx, key, cur)
	})
}
func (e *Engine) drainPendingAuditDeliveries(ctx context.Context) {
	if e == nil || e.kv == nil || e.audit == nil {
		return
	}
	keys, err := e.kv.Keys(ctx)
	if err != nil {
		return
	}
	for _, k := range keys {
		if strings.HasPrefix(k, auditDeliveryKeyPrefix) {
			if rec, found, err := loadKVJSON[AuditDeliveryRecord](ctx, e.kv, k, "corrupted_audit"); err == nil && found && !rec.Delivered {
				e.drainAuditDelivery(ctx, rec)
			}
		}
	}
}
func (e *Engine) rpcBindingAssignOwner(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	if caller == nil || strings.TrimSpace(caller.ThreadId) == "" {
		return nil, bindingError(ErrCodeThreadRequired, msgThreadRequired, nil)
	}
	deny := func(threadID, workID, ownerThreadID, code, msg string) (any, error) {
		e.recordAssignOwnerRefusalAudit(ctx, caller, threadID, workID, ownerThreadID, code, msg)
		return nil, bindingError(code, msg, nil)
	}
	if caller.Surface == "" || isAgentCaller(caller) {
		return deny(caller.ThreadId, "", "", ErrCodeBindingForbidden, msgBindingForbidden)
	}
	if probeThreadScopeMismatch(raw, caller) != nil {
		return deny(caller.ThreadId, "", "", ErrCodeThreadScopeMismatch, msgThreadScopeMismatch)
	}
	req, err := parseStrictAssignOwnerParams(raw)
	if err != nil {
		e.recordAssignOwnerRefusalAudit(ctx, caller, caller.ThreadId, "", "", ErrCodeInvalidBindingParams, msgInvalidAssignParamsUI)
		return nil, err
	}
	if _, err := e.verifyCallerThread(ctx, caller, req.ThreadID); err != nil {
		code, msg := ErrCodeThreadScopeMismatch, msgThreadScopeMismatch
		var domErr *sappr.DomainError
		if errors.As(err, &domErr) && domErr != nil {
			code, msg = domErr.Code, domErr.Message
		}
		e.recordAssignOwnerRefusalAudit(ctx, caller, caller.ThreadId, req.WorkID, req.OwnerThreadID, code, msg)
		return nil, err
	}
	denyReq := func(code, msg string) (any, error) {
		return deny(req.ThreadID, req.WorkID, req.OwnerThreadID, code, msg)
	}
	group, found, err := e.loadWorkGroup(ctx, req.WorkID)
	if err != nil {
		return nil, err
	}
	if !found {
		return denyReq(ErrCodeBindingWorkNotFound, msgBindingWorkNotFound)
	}
	initialVersion := group.GroupVersion
	defer e.lockBindingScope(group.WorkspaceID, req.ThreadID, req.OwnerThreadID)()
	if group, found, err = e.loadWorkGroup(ctx, req.WorkID); err != nil {
		return nil, err
	} else if !found {
		return denyReq(ErrCodeBindingWorkNotFound, msgBindingWorkNotFound)
	} else if group.GroupVersion != initialVersion {
		return denyReq(ErrCodeBindingOwnerConflict, msgBindingOwnerConflict)
	}
	if group.TargetUnknown || strings.TrimSpace(group.ProfileID) == "" || strings.TrimSpace(group.ActiveEnv) == "" || strings.TrimSpace(group.RouteFingerprint) == "" {
		return denyReq(ErrCodeBindingWorkTargetUnk, msgBindingWorkTargetUnk)
	}
	if busy, berr := e.isWorkGroupBusy(ctx, group); berr != nil {
		return nil, berr
	} else if busy {
		return denyReq(ErrCodeBindingBusy, msgBindingBusy)
	}
	if group.ProjectID != "" {
		if cp := e.resolveCallerProjectID(ctx, caller); cp != "" && cp != group.ProjectID {
			return denyReq(ErrCodeBindingWorkNotFound, msgBindingWorkNotFound)
		}
	}
	ownerInfo, ownerAlive := e.isThreadAvailable(ctx, req.OwnerThreadID)
	if !ownerAlive {
		return denyReq(ErrCodeBindingOwnerUnavailable, msgBindingOwnerUnavailable)
	}
	targetBinding, err := e.loadThreadBinding(ctx, req.OwnerThreadID)
	if err != nil {
		return nil, err
	}
	if (group.ProjectID != "" && ownerInfo != nil && ownerInfo.ProjectID != "" && ownerInfo.ProjectID != group.ProjectID) ||
		(ownerInfo != nil && ownerInfo.WorkspaceID != "" && ownerInfo.WorkspaceID != group.WorkspaceID) ||
		targetBinding == nil || targetBinding.Detached || targetBinding.ProfileID != group.ProfileID ||
		!strings.EqualFold(targetBinding.ActiveEnv, group.ActiveEnv) || targetBinding.RouteFingerprint != group.RouteFingerprint {
		return denyReq(ErrCodeBindingOwnerMismatch, msgBindingOwnerMismatch)
	}
	expectedPrevOwner, hasExpectedPrev, err := e.loadWorkOwner(ctx, req.WorkID)
	if err != nil {
		return nil, err
	}
	previousOwnerID := ""
	if hasExpectedPrev {
		if expectedPrevOwner.OwnerThreadID == req.OwnerThreadID {
			return AssignOwnerResult{WorkID: req.WorkID, OwnerThreadID: req.OwnerThreadID}, nil
		}
		if _, prevAlive := e.isThreadAvailable(ctx, expectedPrevOwner.OwnerThreadID); prevAlive {
			return denyReq(ErrCodeBindingOwnerConflict, msgBindingOwnerConflict)
		}
		previousOwnerID = expectedPrevOwner.OwnerThreadID
	}
	var delivery AuditDeliveryRecord
	var didAssign bool
	nowStr := e.bindingNow().UTC().Format(time.RFC3339Nano)
	err = store.RunInTx(ctx, e.kv, func(tx store.KVTx) error {
		latestGroup, gFound, gerr := loadWorkGroupInTx(tx, req.WorkID)
		if gerr != nil {
			return gerr
		}
		if !gFound {
			return bindingError(ErrCodeBindingWorkNotFound, msgBindingWorkNotFound, nil)
		}
		if latestGroup.GroupVersion != initialVersion {
			return bindingError(ErrCodeBindingOwnerConflict, msgBindingOwnerConflict, nil)
		}
		prevOwner, hasOwner, oerr := loadWorkOwnerInTx(tx, req.WorkID)
		if oerr != nil {
			return oerr
		}
		if hasOwner {
			if prevOwner.OwnerThreadID == req.OwnerThreadID {
				return nil
			}
			if !hasExpectedPrev || prevOwner.OwnerThreadID != expectedPrevOwner.OwnerThreadID {
				return bindingError(ErrCodeBindingOwnerConflict, msgBindingOwnerConflict, nil)
			}
		} else if hasExpectedPrev {
			return bindingError(ErrCodeBindingOwnerConflict, msgBindingOwnerConflict, nil)
		}
		auditEventID := "aud-" + uuid.NewString()
		delivery = AuditDeliveryRecord{
			AuditEventID: auditEventID, CreatedAt: nowStr,
			Event: e.buildSanitizedAssignAuditEvent(auditEventID, caller, req.ThreadID, req.WorkID, previousOwnerID, req.OwnerThreadID, latestGroup.ProfileID, latestGroup.ActiveEnv, "success", "", ""),
		}
		if terr := saveKVJSONInTx(tx, canonical.AuditDeliveryKey(auditEventID), delivery); terr != nil {
			return terr
		}
		if e.opts.BeforeWorkOwnerCommit != nil && e.opts.BeforeWorkOwnerCommit(tx, req.WorkID, req.OwnerThreadID) != nil {
			return storeErr("commit_hook_error")
		}
		if serr := saveKVJSONInTx(tx, canonical.WorkOwnerKey(req.WorkID), WorkOwnerRecord{
			WorkID: req.WorkID, OwnerThreadID: req.OwnerThreadID, PreviousOwnerThreadID: previousOwnerID,
			WorkspaceID: latestGroup.WorkspaceID, ProfileID: latestGroup.ProfileID, ActiveEnv: latestGroup.ActiveEnv,
			RouteFingerprint: latestGroup.RouteFingerprint, GroupVersion: latestGroup.GroupVersion,
			AssignedBy: firstNonEmptyStr(caller.Surface, "human"), AssignedAt: nowStr, AuditEventID: auditEventID,
		}); serr != nil {
			return serr
		}
		didAssign = true
		return nil
	})
	if err != nil {
		if de, ok := err.(*sappr.DomainError); ok && de.Code != ErrCodeBindingStoreError {
			e.recordAssignOwnerRefusalAudit(ctx, caller, req.ThreadID, req.WorkID, req.OwnerThreadID, de.Code, de.Message)
		}
		return nil, err
	}
	if didAssign {
		e.drainAuditDelivery(ctx, delivery)
	}
	return AssignOwnerResult{WorkID: req.WorkID, OwnerThreadID: req.OwnerThreadID}, nil
}
