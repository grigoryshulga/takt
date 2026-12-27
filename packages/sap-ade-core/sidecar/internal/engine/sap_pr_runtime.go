package engine

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"sap-ade-sidecar/internal/agentmcp"
	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/domain/publishorder"
	"sap-ade-sidecar/internal/gitworktree"
	"sap-ade-sidecar/internal/jobs"
	"sap-ade-sidecar/internal/operations"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sap"
	"sap-ade-sidecar/internal/sappr"
	"sap-ade-sidecar/internal/sappr/fsm"
	"sap-ade-sidecar/internal/store"
)

func (e *Engine) initSapPrSubsystems() error {
	e.serverCtx, e.serverCancel = context.WithCancel(context.Background())
	var pubOpts []sappr.PublicationStoreOption
	if e.stateDir != "" {
		pubOpts = append(pubOpts, sappr.WithBlobDir(filepath.Join(e.stateDir, "sap-pr-blobs")))
	}
	e.pubStore = sappr.NewPublicationStore(e.kv, pubOpts...)
	var err error
	if e.prMgr, err = sappr.NewManager(sappr.ManagerOptions{PublicationStore: e.pubStore}); err != nil {
		return err
	}
	e.jobRunner = jobs.NewRunner(jobs.RunnerOptions{
		JobStore: e.pubStore, ServerCtx: e.serverCtx, MaxReadConcurrency: jobs.DefaultMaxSAPReadConcurrency, ShutdownTimeout: e.shutdownTimeout(),
		OnJobChanged: func(job jobs.BackgroundJob) {
			if e.notifier != nil {
				_ = e.notifier.UIEvent(jobs.TopicJobChanged, map[string]any{"job": job})
			}
		},
		OnPersistError: func(jobID, op string, err error) {
			if e.notifier != nil {
				_ = e.notifier.Log("warn", fmt.Sprintf("SAP job persistence error (%s, job=%s): %v", op, jobID, err), map[string]any{"jobId": jobID, "op": op})
			}
		},
	})
	e.mergeRunner, err = sappr.NewMergeRunner(sappr.MergeRunnerOptions{Manager: e.prMgr, Jobs: e.jobRunner, Backend: &engineMergeBackend{engine: e}})
	if err != nil {
		return err
	}
	if ob := e.pubStore.Outbox(); ob != nil {
		w, wErr := store.NewOutboxWorker(ob, store.OutboxWorkerOptions{
			Owner: "engine-outbox",
			Dispatcher: &store.OutboxDispatcher{
				Handlers: map[store.OutboxKind]store.OutboxHandler{
					store.OutboxKindUIEvent:             e.handleOutboxUIEvent,
					store.OutboxKindAuditEvent:          e.handleOutboxAuditEvent,
					store.OutboxKindPushOutcomeReport:   e.handleOutboxPushOutcomeReport,
					store.OutboxKindTriggerPostATC:      e.handleOutboxTriggerPostATC,
					store.OutboxKindTriggerChildRecheck: e.handleOutboxTriggerChildRecheck,
				},
			},
			OnError: func(rec store.OutboxRecord, err error) {
				if e.notifier != nil {
					_ = e.notifier.Log("warn", fmt.Sprintf("SAP PR outbox delivery error (kind=%s, id=%s): %v", rec.Kind, rec.OutboxID, err), map[string]any{"outboxId": rec.OutboxID, "kind": string(rec.Kind)})
				}
			},
		})
		if wErr != nil {
			return wErr
		}
		e.outboxWorker = w
		e.pubStore.SetOnOutboxEnqueued(w.Notify)
		e.outboxWG.Add(1)
		go func() {
			defer e.outboxWG.Done()
			_ = w.Run(e.serverCtx)
		}()
	}
	return nil
}

func (e *Engine) OutboxWorker() *store.OutboxWorker { return e.outboxWorker }

func decodeOutboxEffect(rec store.OutboxRecord) (fsm.OutboxEffect, error) {
	var eff fsm.OutboxEffect
	if err := json.Unmarshal(rec.PayloadJSON, &eff); err != nil {
		return fsm.OutboxEffect{}, err
	}
	return eff, nil
}

func (e *Engine) handleOutboxUIEvent(ctx context.Context, rec store.OutboxRecord) error {
	eff, err := decodeOutboxEffect(rec)
	if err != nil || e.prMgr == nil || strings.TrimSpace(eff.PRID) == "" {
		return err
	}
	// Close transitions emit actor-tagged sap.pr.changed synchronously from RPC/MCP handlers;
	// avoid overwriting actorKind with an untagged duplicate UI event.
	actorKind := strings.TrimSpace(eff.Metadata["actorKind"])
	if eff.Outcome == string(sappr.StateClosed) && actorKind == "" {
		return nil
	}
	pr, err := e.prMgr.Get(ctx, eff.PRID)
	if err != nil {
		if sappr.IsCode(err, sappr.ErrCodeNotFound) {
			return nil
		}
		return err
	}
	if pr.State == sappr.StateClosed && actorKind == "" {
		return nil
	}
	e.emitPrChangedWithActor(pr, actorKind)
	return nil
}

func (e *Engine) handleOutboxAuditEvent(ctx context.Context, rec store.OutboxRecord) error {
	eff, err := decodeOutboxEffect(rec)
	if err != nil || e.audit == nil {
		return err
	}
	meta := map[string]any{
		"prId": eff.PRID, "commitOid": eff.CommitOID, "executionEpoch": eff.ExecutionEpoch,
		"outboxId": rec.OutboxID, "idempotencyKey": rec.IdempotencyKey, "action": eff.Action,
	}
	if eff.Transport != "" {
		meta["transport"] = eff.Transport
	}
	if eff.JobID != "" {
		meta["jobId"] = eff.JobID
	}
	e.audit.Record(ctx, store.AuditEventDraft{
		Actor: "system", Kind: "execute", Tool: "sap_pr_fsm_" + eff.Action, Operation: "sap_pr_fsm_" + eff.Action,
		ProposalID: eff.PRID, Decision: string(policy.DecisionConfirm), Outcome: cmp.Or(eff.Outcome, "recorded"),
		ErrorCode: eff.ErrorCode, ErrorMessage: eff.Summary, Metadata: meta,
	}, store.SanitizeOptions{Credentials: diagnostics.Credentials{}})
	return nil
}

func (e *Engine) handleOutboxPushOutcomeReport(ctx context.Context, rec store.OutboxRecord) error {
	eff, err := decodeOutboxEffect(rec)
	if err != nil || e.prMgr == nil || strings.TrimSpace(eff.PRID) == "" {
		return err
	}
	// Wait for the originating merge/reconcile goroutine to finish its synchronous step-level
	// push-outcome report before checking PushReportID, preventing duplicate reports without sleep.
	if eff.JobID != "" && e.jobRunner != nil {
		_, _ = e.jobRunner.Wait(ctx, eff.JobID)
		if ctx.Err() != nil {
			return ctx.Err()
		}
	}
	pr, err := e.prMgr.Get(ctx, eff.PRID)
	if err != nil {
		if sappr.IsCode(err, sappr.ErrCodeNotFound) {
			return nil
		}
		return err
	}
	// Idempotent: skip if push outcome was already reported synchronously with full step objects.
	if pr.LastMergeJob != nil && strings.TrimSpace(pr.LastMergeJob.PushReportID) != "" {
		return nil
	}
	if pr.PendingCheckpoint != nil && pr.PendingCheckpoint.PushReported {
		return nil
	}
	reportID, rErr := (&engineMergeBackend{engine: e}).ReportPushOutcome(ctx, sappr.PushOutcomeEvent{
		PrID: pr.ID, PrNumber: pr.Number, WorkspaceID: pr.WorkspaceID, ProfileID: pr.ProfileID,
		CommitOID: pr.HeadCommitOID, Transport: cmp.Or(eff.Transport, pr.ResolvedTransport),
		JobID: eff.JobID, Result: eff.Outcome, Reason: eff.Summary, RequestID: pr.ID,
	})
	if rErr != nil {
		return rErr
	}
	if reportID != "" && eff.JobID != "" {
		_, _ = e.prMgr.SetMergeJobPushReportID(ctx, pr.ID, eff.JobID, reportID)
	}
	return nil
}

func (e *Engine) handleOutboxTriggerPostATC(_ context.Context, rec store.OutboxRecord) error {
	_, err := decodeOutboxEffect(rec)
	return err
}

func (e *Engine) handleOutboxTriggerChildRecheck(ctx context.Context, rec store.OutboxRecord) error {
	eff, err := decodeOutboxEffect(rec)
	if err != nil || e.prMgr == nil || len(eff.ChildPRIDs) == 0 {
		return err
	}
	for _, childID := range eff.ChildPRIDs {
		if id := strings.TrimSpace(childID); id != "" {
			if child, gErr := e.prMgr.Get(ctx, id); gErr == nil && child != nil && !child.State.IsTerminal() {
				_, _ = e.StartPrChecks(ctx, child.ID, nil)
			}
		}
	}
	return nil
}

func (e *Engine) Start(ctx context.Context) error {
	if !e.initialized.Load() {
		return errors.New("engine is not initialized")
	}
	opCtx, endOp, err := e.beginOperation(ctx)
	if err != nil {
		return err
	}
	defer endOp()
	if !e.started.CompareAndSwap(false, true) {
		return nil
	}
	if e.mergeRunner != nil {
		if _, err := e.mergeRunner.RecoverOnStartup(opCtx); err != nil {
			_ = e.notifier.Log("warn", fmt.Sprintf("SAP PR startup recovery warning: %v", err), nil)
		}
	}
	if e.settingsMgr != nil {
		e.settingsMgr.mu.Lock()
		e.settingsMgr.drainSecretCleanup(opCtx)
		e.settingsMgr.mu.Unlock()
	}
	e.drainPendingAuditDeliveries(opCtx)
	e.cleanupOrphanedWorktreeClaims(opCtx)
	return nil
}

func (e *Engine) startAsync(serveCtx context.Context) {
	e.mu.Lock()
	if e.closed || !e.initialized.Load() {
		e.mu.Unlock()
		return
	}
	serverCtx := e.serverCtx
	e.startupWG.Add(1)
	e.mu.Unlock()
	go func() {
		defer e.startupWG.Done()
		runCtx := cmp.Or(serverCtx, context.Background())
		if serveCtx != nil {
			var cancel context.CancelFunc
			runCtx, cancel = context.WithCancel(runCtx)
			defer context.AfterFunc(serveCtx, cancel)()
			defer cancel()
		}
		_ = e.Start(runCtx)
	}()
}

func (e *Engine) PublicationStore() *sappr.PublicationStore { return e.publicationStore() }

func (e *Engine) publicationStore() *sappr.PublicationStore {
	if e == nil {
		return nil
	}
	if e.pubStore != nil && e.pubStore.KV() == e.kv {
		return e.pubStore
	}
	return sappr.NewPublicationStore(e.kv)
}

func (e *Engine) MergeRunner() *sappr.MergeRunner { return e.mergeRunner }

func (e *Engine) cleanupOrphanedWorktreeClaims(ctx context.Context) {
	if e.workspace == nil {
		return
	}
	res, err := e.workspace.ListWorkspaces(ctx)
	if err != nil {
		return
	}
	for _, w := range res.Workspaces {
		if id, p := strings.TrimSpace(w.ID), strings.TrimSpace(w.Path); id != "" && p != "" {
			if _, err := os.Stat(p); os.IsNotExist(err) {
				e.cleanupMissingWorktree(ctx, id, p)
			}
		}
	}
	if e.prMgr == nil {
		return
	}
	if activePRs, err := e.prMgr.List(ctx, sappr.ListFilter{ActiveOnly: true}); err == nil {
		for _, pr := range activePRs {
			if pr.WorktreePath != "" {
				if _, err := os.Stat(pr.WorktreePath); os.IsNotExist(err) {
					if pr.State == sappr.StateOpen || pr.State == sappr.StateNeedsAttention {
						_, _, _ = e.prMgr.Close(ctx, pr.ID)
					}
					e.cleanupMissingWorktree(ctx, pr.WorkspaceID, pr.WorktreePath)
				}
			}
		}
	}
}

func (e *Engine) emitPrChanged(pr *sappr.SapPullRequest) { e.emitPrChangedWithActor(pr, "") }

func sapPrRepositoryForProfile(profileID string) string {
	p := strings.ToLower(strings.TrimSpace(profileID))
	if p == "" || strings.HasPrefix(p, "sap-pr/") {
		return p
	}
	return "sap-pr/" + p
}

func parseSapPrProfileID(repository string) string {
	return strings.TrimSpace(strings.TrimPrefix(strings.ToLower(strings.Trim(strings.TrimSpace(repository), "/")), "sap-pr/"))
}

// --- Unified SAP bridge & typed step helpers ---

func (e *Engine) checkStepStatusAndLock(ctx context.Context, opCtx *operations.WorkspaceContext, rc *ResolvedContext, pr *sappr.SapPullRequest, st sappr.MergeStep, ts typedStepTarget, ownTransports map[string]bool, trTextCache map[string]string, statusType string, persistPkg bool) (map[string]any, foreignLockInfo, string, error) {
	statusMap, err := e.readStepObjectStatus(ctx, opCtx, statusType, st.ObjectName)
	if err != nil {
		return nil, foreignLockInfo{}, "", err
	}
	confirmedPkg := ""
	if persistPkg {
		if confirmedPkg = extractConfirmedOccupancyPackage(statusMap); confirmedPkg != "" && ts.canonKey != "" {
			if rErr := e.recordPreflightObjectPackage(ctx, pr, ts.canonKey, confirmedPkg); rErr != nil {
				return nil, foreignLockInfo{}, "", fmt.Errorf("Не удалось сохранить подтверждённый пакет объекта %s: %w", st.ObjectKey, rErr)
			}
		}
	}
	lockInfo := detectForeignLockForStep(statusMap, ownTransports, st)
	if lockInfo.Foreign && lockInfo.ForeignText == "" && lockInfo.ForeignTransport != "" {
		lockInfo.ForeignText = e.lookupTransportText(ctx, rc, trTextCache, lockInfo.ForeignTransport)
	}
	return statusMap, lockInfo, confirmedPkg, nil
}

func cloneMapNonNil(in map[string]any) map[string]any {
	if out := maps.Clone(in); out != nil {
		return out
	}
	return map[string]any{}
}

func (e *Engine) callSAP(ctx context.Context, opCtx *operations.WorkspaceContext, writeOp, tool string, args map[string]any) (any, error) {
	return e.sapBridge.Run(ctx, opCtx, writeOp, operations.SessionOptions{}, func(sctx context.Context, sess *operations.Session) (any, error) {
		return sess.Call(sctx, tool, args)
	})
}

func (e *Engine) callSAPMap(ctx context.Context, opCtx *operations.WorkspaceContext, writeOp, tool string, args map[string]any) (map[string]any, error) {
	raw, err := e.callSAP(ctx, opCtx, writeOp, tool, args)
	if err != nil {
		return nil, err
	}
	m, _ := raw.(map[string]any)
	return m, nil
}

func (e *Engine) readStepObjectStatus(ctx context.Context, opCtx *operations.WorkspaceContext, objType, objName string) (map[string]any, error) {
	raw, err := e.sapBridge.Run(ctx, opCtx, "", operations.SessionOptions{}, func(sctx context.Context, sess *operations.Session) (any, error) {
		return operations.ReadObjectStatus(sctx, func(cctx context.Context, n string, a map[string]any) (any, error) { return sess.Call(cctx, n, a) }, map[string]any{"type": objType, "name": objName}, operations.ObjectStatusOptions{AllowLocked: true})
	})
	if err != nil {
		return nil, err
	}
	m, _ := raw.(map[string]any)
	return m, nil
}

func (e *Engine) readSAPClassPart(ctx context.Context, opCtx *operations.WorkspaceContext, clsName, part string) (map[string]any, error) {
	return e.callSAPMap(ctx, opCtx, "", "sap_read_class_part", map[string]any{"name": clsName, "part": part})
}

func (e *Engine) extractPRStepsWithBlobs(ctx context.Context, pr *sappr.SapPullRequest) []sappr.MergeStep {
	steps, _ := sappr.ExtractMergeStepsWithBlobs(pr, func(sha string) ([]byte, error) {
		if e.prMgr == nil {
			return nil, errors.New("pr manager nil")
		}
		return e.prMgr.ReadBlob(ctx, sha)
	})
	return steps
}

type typedStepTarget struct {
	step                                                                 sappr.MergeStep
	opName, normPath, objType, objName, statusType, ddicType, sourceType string
	method, part, partKey, pkgName, canonKey                             string
	args                                                                 map[string]any
	isDDIC, isSource, isPart                                             bool
}

func parseTypedStep(step sappr.MergeStep) typedStepTarget {
	opName, args := parseMergeStepRaw(step)
	objName := strings.ToUpper(strings.TrimSpace(cmp.Or(step.ObjectName, strFromMap(args, "name"))))
	ddicType, ddicOK := resolveStepDDICType(opName, step, args)
	srcType, isSrc := abap.NormalizeSourceType(step.ObjectType)
	part, pathPart := strings.ToLower(strings.TrimSpace(strFromMap(args, "part"))), false
	if step.Path != "" {
		if cp, ok := gitworktree.ParseClassPartPath(step.Path); ok {
			pathPart = true
			part = cmp.Or(part, strings.ToLower(strings.TrimSpace(cp.Part)))
			objName = cmp.Or(objName, strings.ToUpper(strings.TrimSpace(cp.ClassName)))
		}
	}
	partKey := ""
	if step.ObjectKey != "" {
		bk, pk := sappr.NormalizePreflightObjectKey(step.ObjectKey)
		if part == "" && pk != "" {
			partKey = pk
		}
		if objName == "" && strings.HasPrefix(bk, "CLASS:") {
			objName = strings.TrimPrefix(bk, "CLASS:")
		}
	}
	if partKey == "" && objName != "" && part != "" && (opName == "sap_write_class_part" || pathPart) {
		partKey = "CLASS:" + objName + ":part:" + part
	}
	return typedStepTarget{
		step: step, opName: opName, args: args, normPath: normalizeStepPath(step.Path),
		objType: strings.TrimSpace(cmp.Or(step.ObjectType, strFromMap(args, "type"))), objName: objName,
		statusType: resolveStepObjectStatusType(opName, step, args), ddicType: ddicType,
		isDDIC:     (opName == "sap_write_ddic" || opName == "sap_patch_structure" || opName == "sap_delete_ddic") && ddicOK && ddicType != "",
		sourceType: srcType, isSource: isSrc, method: sappr.StepMethod(step), part: part,
		isPart: (opName == "sap_write_class_part" && part != "") || pathPart, partKey: partKey,
		pkgName:  strings.ToUpper(strings.TrimSpace(cmp.Or(strFromMap(args, "packageName"), strFromMap(args, "targetPackage"), strFromMap(args, "package")))),
		canonKey: canonicalStepObjectKey(step, step.ObjectType, step.ObjectName),
	}
}

func parseMergeStepRaw(step sappr.MergeStep) (string, map[string]any) {
	opName, args := "", map[string]any{}
	if len(step.Raw) > 0 {
		var parsed map[string]any
		if json.Unmarshal(step.Raw, &parsed) == nil {
			opName = cmp.Or(strFromMap(parsed, "tool"), strFromMap(parsed, "operation"), strFromMap(parsed, "name"))
			src, _ := parsed["arguments"].(map[string]any)
			if src == nil {
				src, _ = parsed["args"].(map[string]any)
			}
			maps.Copy(args, src)
		}
	}
	return opName, args
}

func isNonObjectPreflightStep(opName string, step sappr.MergeStep) bool {
	switch opName {
	case "sap_create_transport", "sap_create_transport_task", "sap_update_transport_description",
		"sap_create_package", "sap_create_function_group", "sap_create_function_module", "sap_install_bridge":
		return true
	}
	return step.ObjectType == "" || step.ObjectName == ""
}

func isPlaceholderETag(et string) bool {
	t := strings.TrimSpace(et)
	if t == "" || strings.EqualFold(t, "new") {
		return true
	}
	trimmed := strings.Trim(t, `"`)
	return len(trimmed) > 0 && strings.Trim(trimmed, "0") == ""
}

func normalizeStepPath(raw string) string {
	if p := strings.TrimSpace(raw); p != "" {
		if cleaned := filepath.ToSlash(filepath.Clean(p)); cleaned != "." {
			return cleaned
		}
	}
	return ""
}

func resolveStepDDICType(opName string, step sappr.MergeStep, stepArgs map[string]any) (string, bool) {
	if dt, ok := abap.NormalizeDDICType(strFromMap(stepArgs, "type")); ok {
		return dt, true
	}
	if opName == "sap_patch_structure" {
		return "STRUCTURE", true
	}
	return abap.NormalizeDDICType(step.ObjectType)
}

func resolveStepObjectStatusType(opName string, step sappr.MergeStep, stepArgs map[string]any) string {
	if opName == "sap_write_ddic" || opName == "sap_patch_structure" || opName == "sap_delete_ddic" {
		if dt, ok := resolveStepDDICType(opName, step, stepArgs); ok {
			return dt
		}
	}
	return strings.TrimSpace(cmp.Or(step.ObjectType, strFromMap(stepArgs, "type")))
}

func staleSourceDetails(step sappr.MergeStep, extra map[string]any) map[string]any {
	d := map[string]any{"stale": true, "conflict": true, "reason": sappr.CheckReasonStaleSource, "objectKey": step.ObjectKey, "objectType": step.ObjectType, "objectName": step.ObjectName}
	maps.Copy(d, extra)
	return d
}

func mapAutoSyncFailure(step sappr.MergeStep, conflictErr error) (string, string, map[string]any) {
	var de *sappr.DomainError
	if errors.As(conflictErr, &de) && de != nil && (de.Code == "STALE_SOURCE" || de.Code == sappr.ErrCodeGrantInvalid) {
		reason := de.Code
		if reason == "STALE_SOURCE" {
			reason = sappr.CheckReasonStaleSource
		}
		return reason, de.Message, de.Details
	}
	return "preflight_failed", fmt.Sprintf("Не удалось автоматически синхронизировать baseline объекта %s: %s", step.ObjectKey, formatReadableSapError(conflictErr)), nil
}

// --- Background PR Checks ---

func (e *Engine) StartPrChecks(ctx context.Context, prID string, checkNames []string) (*jobs.BackgroundJob, error) {
	opCtx, endOp, err := e.beginOperation(ctx)
	if err != nil {
		return nil, err
	}
	defer endOp()
	if e.prMgr == nil || e.jobRunner == nil {
		return nil, errors.New("SAP PR subsystem is not initialized")
	}
	pr, err := e.prMgr.Get(opCtx, prID)
	if err != nil {
		return nil, err
	}
	fallbackCaller, ownerTID := "", strings.TrimSpace(pr.OwnerThreadID)
	if ownerTID == "" {
		if tid := strings.TrimSpace(sappr.CallerThreadIDFromContext(opCtx)); tid != "" {
			ownerTID, fallbackCaller = tid, tid
		}
	}
	return e.jobRunner.Submit(jobs.SubmitRequest{
		Kind: jobs.KindPrChecks, WorkspaceID: pr.WorkspaceID, ProfileID: pr.ProfileID, OwnerThreadID: ownerTID,
		PrID: pr.ID, PrNumber: pr.Number, CommitOID: pr.HeadCommitOID, Phase: "checking",
		Label: fmt.Sprintf("Проверка PR#%d", pr.Number), TotalSteps: 3,
	}, func(jc *jobs.JobContext) error { return e.runPrChecksJob(jc, pr.ID, fallbackCaller, checkNames) })
}

func (e *Engine) runPrChecksJob(jc *jobs.JobContext, prID, fallbackCallerThreadID string, checkNames []string) error {
	ctx := jc.Context()
	pr, err := e.prMgr.Get(ctx, prID)
	if err != nil {
		return err
	}
	startHeadCommitOID, startDependsOn := pr.HeadCommitOID, pr.DependsOn
	if strings.TrimSpace(pr.OwnerThreadID) == "" && strings.TrimSpace(fallbackCallerThreadID) != "" {
		ctx = sappr.WithCallerThreadID(ctx, fallbackCallerThreadID)
	}
	now, wantFilter := time.Now().UTC().Format(time.RFC3339Nano), make(map[string]bool, len(checkNames))
	for _, n := range checkNames {
		if t := strings.TrimSpace(n); t != "" {
			wantFilter[t] = true
		}
	}
	shouldRun := func(kind string) bool { return len(wantFilter) == 0 || wantFilter[kind] }

	var mu sync.Mutex
	var results []sappr.SapPrCheck
	addCheck := func(c sappr.SapPrCheck) { mu.Lock(); results = append(results, c); mu.Unlock() }

	var parent *sappr.SapPullRequest
	if pr.DependsOn != "" {
		parent, _ = e.prMgr.Get(ctx, pr.DependsOn)
	}

	var wg sync.WaitGroup
	runAsync := func(fn func()) { wg.Add(1); go func() { defer wg.Done(); fn() }() }
	if shouldRun(sappr.CheckKindStackDependency) {
		runAsync(func() { addCheck(sappr.EvaluateStackDependencyCheck(pr, parent, now)) })
	}
	if shouldRun(sappr.CheckKindWorktreeOverlap) {
		runAsync(func() {
			var conflicts []sappr.OverlapConflict
			if intra, err := e.publicationStore().DetectIntraWorktreeOverlaps(ctx, pr.WorkspaceID); err == nil {
				for _, ov := range intra {
					other := ov.PrA
					if ov.PrA != nil && ov.PrA.ID == pr.ID {
						other = ov.PrB
					} else if ov.PrB == nil || ov.PrB.ID != pr.ID {
						other = nil
					}
					if other != nil {
						conflicts = append(conflicts, sappr.OverlapConflict{ObjectKey: ov.ObjectKey, Methods: ov.Methods, OtherPrID: other.ID, OtherPrNumber: other.Number, SameWorktree: true})
					}
				}
			}
			addCheck(sappr.EvaluateWorktreeOverlapCheck(conflicts, pr.HeadCommitOID, now))
		})
	}

	steps, syncedSnap := e.extractPRStepsWithBlobs(ctx, pr), maps.Clone(pr.SyncedTargetFiles)
	deferSyntaxForParent := pr.DependsOn != "" && parent != nil && parent.State != sappr.StateMerged
	checkScope, rc, rcErr := e.resolvePRScopeContext(ctx, pr, true)
	checkCtx := ctx
	if rcErr == nil {
		checkCtx = sappr.WithExecutionScope(ctx, checkScope)
	}
	var preflightAutoSynced bool
	if shouldRun(sappr.CheckKindSyntaxArch) {
		runAsync(func() {
			if deferSyntaxForParent {
				chk := sappr.SapPrCheck{Kind: sappr.CheckKindSyntaxArch, Status: sappr.CheckStatusPending, Reason: "waiting_for_parent_merge", Summary: fmt.Sprintf("Ожидает merge родительского PR#%d (%s)", parent.Number, parent.State), Blocking: true, CommitOID: pr.HeadCommitOID, Details: map[string]any{"parentPrId": parent.ID, "parentPrNumber": parent.Number, "parentState": parent.State}, UpdatedAt: now}
				if parent.State == sappr.StateClosed {
					chk.Status, chk.Reason, chk.Summary, chk.Blocking = sappr.CheckStatusSkipped, "parent_closed", fmt.Sprintf("Отменено: родительский PR#%d закрыт", parent.Number), false
				}
				addCheck(chk)
				return
			}
			chk, _ := e.evaluateSyntaxAndArch(checkCtx, pr, rc, rcErr, syncedSnap, steps, now, jc)
			addCheck(chk)
		})
	}
	if shouldRun(sappr.CheckKindPreflightEtag) {
		if rcErr != nil || rc == nil || rc.Profile == nil {
			addCheck(sappr.SapPrCheck{Kind: sappr.CheckKindPreflightEtag, Status: sappr.CheckStatusSkipped, Summary: "SAP-профиль не подключён для preflight", CommitOID: pr.HeadCommitOID, UpdatedAt: now})
		} else {
			runAsync(func() {
				chk, synced := e.runPreflightETagCheck(ctx, checkCtx, jc, pr, parent, rc, steps, now)
				if synced {
					mu.Lock()
					preflightAutoSynced = true
					mu.Unlock()
				}
				if ctx.Err() == nil {
					addCheck(chk)
				}
			})
		}
	}
	wg.Wait()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if preflightAutoSynced && shouldRun(sappr.CheckKindSyntaxArch) && !deferSyntaxForParent {
		latestPR, lErr := e.prMgr.Get(checkCtx, pr.ID)
		if lErr != nil {
			return lErr
		}
		rechecked, _ := e.evaluateSyntaxAndArch(checkCtx, latestPR, rc, rcErr, maps.Clone(latestPR.SyncedTargetFiles), e.extractPRStepsWithBlobs(checkCtx, latestPR), time.Now().UTC().Format(time.RFC3339Nano), jc)
		if idx := slices.IndexFunc(results, func(c sappr.SapPrCheck) bool { return c.Kind == sappr.CheckKindSyntaxArch }); idx >= 0 {
			results[idx] = rechecked
		} else {
			results = append(results, rechecked)
		}
	}
	latest, latestErr := e.prMgr.Get(ctx, pr.ID)
	if latestErr != nil {
		return ctx.Err()
	}
	if latest == nil || latest.State.IsTerminal() || latest.HeadCommitOID != startHeadCommitOID || latest.DependsOn != startDependsOn {
		return nil
	}
	updated, err := e.prMgr.SetChecks(ctx, pr.ID, results...)
	if err != nil {
		return err
	}
	e.emitPrChanged(updated)
	return nil
}

func (e *Engine) verifyMethodStepETag(ctx context.Context, pr *sappr.SapPullRequest, st sappr.MergeStep, method, currentETag string, currentLines []string) error {
	if st.ExpectedETag == "" {
		return e.verifyLazyMethodBaseline(ctx, pr, st, method, currentETag, currentLines)
	}
	if !strings.EqualFold(st.ExpectedETag, "new") && currentETag != "" && !strings.EqualFold(currentETag, st.ExpectedETag) {
		return sappr.NewDomainError("STALE_SOURCE", fmt.Sprintf("Метод %s.%s изменён в SAP: ожидался ETag %s, фактический %s.", st.ObjectKey, method, st.ExpectedETag, currentETag),
			staleSourceDetails(st, map[string]any{"method": method, "path": st.Path, "expectedEtag": st.ExpectedETag, "actualEtag": currentETag}))
	}
	return nil
}

func (e *Engine) verifyRegularStepETag(checkCtx context.Context, pr *sappr.SapPullRequest, st sappr.MergeStep, statusETag string, readStep func() (string, []string, error)) (string, *sappr.SapPullRequest, bool, bool, error) {
	currentETag := statusETag
	var currentLines []string
	var err error
	if currentETag == "" {
		if currentETag, currentLines, err = readStep(); err != nil {
			return "", nil, false, true, fmt.Errorf("Не удалось прочитать актуальный ETag объекта %s из SAP: %s", st.ObjectKey, formatReadableSapError(err))
		}
	}
	if currentETag == "" || strings.EqualFold(currentETag, st.ExpectedETag) {
		return currentETag, nil, false, false, nil
	}
	if len(currentLines) == 0 {
		freshETag, lines, rErr := readStep()
		if rErr != nil {
			return "", nil, false, true, fmt.Errorf("Не удалось прочитать актуальный исходник объекта %s из SAP: %s", st.ObjectKey, formatReadableSapError(rErr))
		}
		currentETag, currentLines = cmp.Or(freshETag, currentETag), lines
	}
	synced, conflictErr, updatedPR := e.tryAutoSyncStepETag(checkCtx, pr, st, currentETag, currentLines)
	if synced {
		return currentETag, updatedPR, true, false, nil
	}
	return currentETag, nil, false, false, conflictErr
}

func (e *Engine) runPreflightETagCheck(ctx, checkCtx context.Context, jc *jobs.JobContext, pr, parent *sappr.SapPullRequest, rc *ResolvedContext, steps []sappr.MergeStep, now string) (sappr.SapPrCheck, bool) {
	phase := jc.Stats().StartPhase("preflight_etag")
	defer phase.End()
	opCtx, ownTransports, curPR := rc.toOperationsContext(), e.ownTransportsForPR(ctx, pr, rc), pr
	ancestorScope := sappr.CollectUnmergedAncestorPreflightScope(pr, func(id string) (*sappr.SapPullRequest, bool) {
		if parent != nil && parent.ID == id {
			return parent, true
		}
		if e.prMgr == nil {
			return nil, false
		}
		anc, err := e.prMgr.Get(ctx, id)
		return anc, err == nil && anc != nil
	})
	status, summary, blocking, reason := sappr.CheckStatusSuccess, "SM12, E071 и ETag подтверждены", false, ""
	var details map[string]any
	var lockConflicts []map[string]any
	var preflightPackages map[string]string
	deferredObjectsSet, checkedObjectSteps, transportTextCache, autoSyncedAny := map[string]struct{}{}, 0, map[string]string{}, false
	samePRCreatedClasses := collectSamePRCreatedClasses(steps)

	failPreflight := func(r, s string, d map[string]any) {
		status, reason, summary, details, blocking = sappr.CheckStatusFailure, r, s, d, true
	}
	readWithLease := func(st sappr.MergeStep) (string, []string, error, bool) {
		release, acqErr := jc.AcquireRead(ctx, pr.ProfileID)
		if acqErr != nil {
			return "", nil, acqErr, false
		}
		defer release()
		et, lines, calls, rErr := e.readStepCurrentETagAndLines(ctx, opCtx, st)
		phase.AddHTTPCalls(calls)
		return et, lines, rErr, true
	}

	for _, st := range steps {
		ts := parseTypedStep(st)
		if isNonObjectPreflightStep(ts.opName, st) || (ts.opName == "sap_write_class_part" && samePRCreatedClasses[ts.objName] && (st.ExpectedETag == "" || strings.EqualFold(st.ExpectedETag, "new"))) || (ts.opName != "sap_write_class_part" && strings.EqualFold(st.ExpectedETag, "new")) {
			continue
		}
		if ancestorScope.TouchesStep(st) {
			if keys := sappr.StepPreflightObjectKeys(st); len(keys) > 0 {
				deferredObjectsSet[keys[len(keys)-1]] = struct{}{}
			} else if k := cmp.Or(ts.canonKey, st.ObjectKey); k != "" {
				deferredObjectsSet[k] = struct{}{}
			}
			continue
		}
		checkedObjectSteps++
		release, acqErr := jc.AcquireRead(ctx, pr.ProfileID)
		if acqErr != nil {
			return sappr.SapPrCheck{}, false
		}
		phase.AddHTTPCalls(1)
		statusMap, lockInfo, confirmedPkg, sErr := e.checkStepStatusAndLock(ctx, opCtx, rc, curPR, st, ts, ownTransports, transportTextCache, ts.statusType, true)
		release()
		if sErr != nil {
			failPreflight("preflight_failed", sErr.Error(), nil)
			break
		}
		if confirmedPkg != "" && ts.canonKey != "" {
			if preflightPackages == nil {
				preflightPackages = map[string]string{}
			}
			preflightPackages[ts.canonKey] = confirmedPkg
		}
		if lockInfo.Foreign {
			lockConflicts = append(lockConflicts, foreignLockConflictEntry(st, lockInfo))
			continue
		}
		if len(lockConflicts) > 0 {
			continue
		}
		if ts.method != "" {
			et, lines, rErr, ok := readWithLease(st)
			if !ok {
				return sappr.SapPrCheck{}, false
			}
			if rErr != nil {
				failPreflight("preflight_failed", fmt.Sprintf("Не удалось прочитать актуальный ETag метода %s.%s из SAP: %s", st.ObjectKey, ts.method, formatReadableSapError(rErr)), nil)
				break
			}
			if vErr := e.verifyMethodStepETag(ctx, curPR, st, ts.method, et, lines); vErr != nil {
				r, msg, d := mapAutoSyncFailure(st, vErr)
				if r == "preflight_failed" {
					r, msg = sappr.CheckReasonStaleSource, vErr.Error()
				}
				failPreflight(r, msg, d)
				break
			}
			continue
		}
		if ts.opName == "sap_write_class_part" {
			currentETag, currentLines, etagErr, ok := readWithLease(st)
			if !ok {
				return sappr.SapPrCheck{}, false
			}
			hasExplicitETag, partLabel := st.ExpectedETag != "" && !strings.EqualFold(st.ExpectedETag, "new"), cmp.Or(ts.part, "include")
			failAbsent := func() {
				failPreflight(sappr.CheckReasonStaleSource, fmt.Sprintf("Часть %s класса %s отсутствует или пуста в SAP: ожидался ETag %s.", partLabel, st.ObjectKey, st.ExpectedETag),
					staleSourceDetails(st, map[string]any{"absent": true, "part": ts.part, "path": st.Path, "expectedEtag": st.ExpectedETag, "actualEtag": ""}))
			}
			if etagErr != nil {
				if !isStructuredClassPartAbsentError(etagErr) {
					failPreflight("preflight_failed", fmt.Sprintf("Не удалось прочитать актуальный ETag объекта %s из SAP: %s", st.ObjectKey, formatReadableSapError(etagErr)), nil)
					break
				}
				if hasExplicitETag && !e.stepBaseIsEmptyOrCommentOnlyClassPart(ctx, curPR, st) {
					failAbsent()
					break
				}
				continue
			}
			if !hasExplicitETag {
				if len(currentLines) > 0 && currentETag != "" {
					failPreflight(sappr.CheckReasonStaleSource, fmt.Sprintf("Часть %s класса %s уже существует в SAP (ETag %s), но в шаге не указан актуальный expectedEtag.", partLabel, st.ObjectKey, currentETag),
						staleSourceDetails(st, map[string]any{"part": ts.part, "path": st.Path, "expectedEtag": st.ExpectedETag, "actualEtag": currentETag}))
					break
				}
				continue
			}
			if currentETag == "" {
				if !classPartHasABAPCodeLine(currentLines) && e.stepBaseIsEmptyOrCommentOnlyClassPart(ctx, curPR, st) {
					continue
				}
				failAbsent()
				break
			}
			if !strings.EqualFold(currentETag, st.ExpectedETag) {
				if synced, conflictErr, updatedPR := e.tryAutoSyncStepETag(checkCtx, curPR, st, currentETag, currentLines); synced {
					autoSyncedAny, curPR = true, cmp.Or(updatedPR, curPR)
				} else {
					r, s, d := mapAutoSyncFailure(st, conflictErr)
					failPreflight(r, s, d)
					break
				}
			}
			continue
		}
		if st.ExpectedETag == "" {
			continue
		}
		leaseCancelled := false
		_, updatedPR, synced, readFailed, vErr := e.verifyRegularStepETag(checkCtx, curPR, st, strFromMap(statusMap, "etag"), func() (string, []string, error) {
			et, lines, rErr, ok := readWithLease(st)
			if !ok {
				leaseCancelled = true
			}
			return et, lines, rErr
		})
		if leaseCancelled {
			return sappr.SapPrCheck{}, false
		}
		if synced {
			autoSyncedAny, curPR = true, cmp.Or(updatedPR, curPR)
		} else if vErr != nil {
			if readFailed {
				failPreflight("preflight_failed", vErr.Error(), nil)
			} else {
				r, s, d := mapAutoSyncFailure(st, vErr)
				failPreflight(r, s, d)
			}
			break
		}
	}

	deferredObjects, primaryParent := sappr.SortedPreflightObjectKeys(deferredObjectsSet), ancestorScope.PrimaryUnmergedParent()
	switch {
	case len(deferredObjects) > 0 && checkedObjectSteps == 0:
		status, blocking = sappr.CheckStatusSkipped, false
		if primaryParent != nil && primaryParent.State == sappr.StateClosed {
			reason, summary = "parent_closed", fmt.Sprintf("Отменено: родительский PR #%d закрыт", primaryParent.Number)
		} else {
			reason, summary = "waiting_for_parent_merge", "Ожидает мержа родительского PR"
			if primaryParent != nil && primaryParent.Number > 0 {
				summary = fmt.Sprintf("Ожидает мержа родительского PR #%d", primaryParent.Number)
			}
		}
		details = map[string]any{"deferredObjects": deferredObjects}
		if primaryParent != nil {
			details["deferredByParentPrId"], details["deferredByParentPrNumber"] = primaryParent.ID, primaryParent.Number
			details["parentPrId"], details["parentPrNumber"], details["parentState"] = primaryParent.ID, primaryParent.Number, primaryParent.State
		}
	case len(lockConflicts) > 0:
		status, reason, blocking = sappr.CheckStatusFailure, sappr.CheckReasonForeignLock, true
		summary, details = formatForeignLockConflicts(lockConflicts)
	case status == sappr.CheckStatusSuccess && autoSyncedAny:
		summary = "Исходник и ETag автоматически синхронизированы из SAP; конфликтов нет"
	}
	if len(deferredObjects) > 0 && checkedObjectSteps > 0 {
		details = cloneMapNonNil(details)
		details["deferredObjects"] = deferredObjects
		if primaryParent != nil {
			details["deferredByParentPrId"], details["deferredByParentPrNumber"] = primaryParent.ID, primaryParent.Number
		}
	}
	if len(preflightPackages) > 0 {
		details = cloneMapNonNil(details)
		details["objectPackages"] = preflightPackages
	}
	return sappr.SapPrCheck{Kind: sappr.CheckKindPreflightEtag, Status: status, Reason: reason, Summary: summary, Blocking: blocking, CommitOID: pr.HeadCommitOID, Details: details, UpdatedAt: now}, autoSyncedAny
}

// --- PR Scope & Execution Context ---

type engineMergeBackend struct{ engine *Engine }

func effectivePROwnerThreadID(ctx context.Context, pr *sappr.SapPullRequest) string {
	if pr == nil {
		return ""
	}
	return cmp.Or(strings.TrimSpace(pr.OwnerThreadID), strings.TrimSpace(sappr.CallerThreadIDFromContext(ctx)))
}

type PRScopeMode string

const (
	PRScopeRead    PRScopeMode = "read"
	PRScopeWrite   PRScopeMode = "write"
	PRScopeExecute PRScopeMode = "execute"
)

type PRScopeRequest struct {
	Locator                                                          prLocatorInput
	PR                                                               *sappr.SapPullRequest
	Caller                                                           *protocol.RpcCaller
	AgentScope                                                       *agentmcp.Scope
	BoundContext                                                     *ResolvedContext
	Mode                                                             PRScopeMode
	RequireProfile, RequireCallerContext, AllowDifferentCallerThread bool
	DeferExecutionBindingToJob                                       bool
}

type ResolvedPRScope struct {
	PR             *sappr.SapPullRequest
	Scope          sappr.PRExecutionScope
	Context        *ResolvedContext
	LegacyCallerID string
	Ctx            context.Context
}

func (e *Engine) ResolvePRInScope(ctx context.Context, req PRScopeRequest) (*ResolvedPRScope, error) {
	ctx = cmp.Or(ctx, context.Background())
	if req.PR == nil && e.prMgr == nil {
		return nil, errors.New("SAP PR subsystem is not initialized")
	}
	mode, isAgent := cmp.Or(req.Mode, PRScopeRead), req.AgentScope != nil || req.BoundContext != nil || isAgentCaller(req.Caller)

	var callerWSID, callerTID, boundProfID, agentWTRoot string
	if req.BoundContext != nil {
		callerWSID, boundProfID = strings.TrimSpace(req.BoundContext.Workspace.ID), strings.TrimSpace(req.BoundContext.Saved.Profile.ID)
	}
	if req.AgentScope != nil {
		callerWSID, callerTID, agentWTRoot = cmp.Or(callerWSID, strings.TrimSpace(req.AgentScope.WorkspaceID)), strings.TrimSpace(req.AgentScope.ThreadID), strings.TrimSpace(req.AgentScope.WorktreeRoot)
	}
	if req.Caller != nil {
		callerWSID, callerTID = cmp.Or(callerWSID, strings.TrimSpace(req.Caller.WorkspaceId)), cmp.Or(callerTID, strings.TrimSpace(req.Caller.ThreadId))
	}

	var callerRec *ThreadBindingRecord
	var callerRecLoaded bool
	loadCallerRec := func() (*ThreadBindingRecord, error) {
		if callerRecLoaded || callerTID == "" {
			return callerRec, nil
		}
		rec, err := e.loadThreadBinding(ctx, callerTID)
		if err == nil {
			callerRec, callerRecLoaded = rec, true
		}
		return rec, err
	}

	pr := req.PR
	if pr == nil {
		loc, fallbackProf := req.Locator, boundProfID
		if loc.effectiveProfileID() == "" && fallbackProf == "" && callerTID != "" {
			rec, err := loadCallerRec()
			if err != nil {
				return nil, err
			}
			if rec != nil && !rec.Detached {
				fallbackProf = strings.TrimSpace(rec.ProfileID)
			}
		}
		loc.WorkspaceID = cmp.Or(strings.TrimSpace(loc.WorkspaceID), callerWSID)
		var err error
		if pr, err = e.lookupPR(ctx, loc, fallbackProf); err != nil {
			return nil, err
		}
	}
	if pr == nil {
		return nil, sappr.NewScopeMissingError(sappr.ErrCodeScopeMissing, "pr", "SAP PR не указан.", nil)
	}
	wsID, prProf, prOwner := strings.TrimSpace(pr.WorkspaceID), strings.TrimSpace(pr.ProfileID), strings.TrimSpace(pr.OwnerThreadID)
	if wsID == "" {
		return nil, sappr.NewScopeMissingError(sappr.ErrCodeScopeMissing, "workspace", "У SAP PR отсутствует workspaceId.", map[string]any{"prId": pr.ID})
	}
	isLegacy := prOwner == ""

	for _, rawWS := range []string{strings.TrimSpace(req.Locator.WorkspaceID), strings.TrimSpace(req.Locator.WorkspaceRoot), callerWSID, agentWTRoot} {
		if rawWS != "" && !e.workspaceMatchesPR(ctx, pr, rawWS) {
			return nil, sappr.NewScopeMismatchError(sappr.ErrCodeScopeMismatch, "workspace", wsID, rawWS, fmt.Sprintf("Workspace %s не совпадает с workspace PR#%d (%s).", rawWS, pr.Number, wsID),
				map[string]any{"prId": pr.ID, "prNumber": pr.Number, "prWorkspaceId": wsID, "requestedWorkspace": rawWS, "legacyFallback": isLegacy})
		}
	}
	if prProf != "" {
		locProf, locRepo := strings.TrimSpace(req.Locator.ProfileID), strings.TrimSpace(req.Locator.Repository)
		for _, chk := range []struct {
			val, key, msg string
			fold          bool
			extra         map[string]any
		}{
			{locProf, "requestedProfileId", fmt.Sprintf("SAP-профиль %s не совпадает с профилем PR#%d (%s).", locProf, pr.Number, prProf), false, nil},
			{parseSapPrProfileID(locRepo), "requestedProfileId", fmt.Sprintf("Репозиторий %s не совпадает с профилем PR#%d (%s).", locRepo, pr.Number, prProf), true, map[string]any{"repository": locRepo}},
			{boundProfID, "boundProfileId", fmt.Sprintf("Привязанный SAP-профиль %s не совпадает с профилем PR#%d (%s).", boundProfID, pr.Number, prProf), false, map[string]any{"threadId": callerTID}},
		} {
			if chk.val != "" && ((chk.fold && !strings.EqualFold(chk.val, prProf)) || (!chk.fold && chk.val != prProf)) {
				d := map[string]any{"prId": pr.ID, "prNumber": pr.Number, "prProfileId": prProf, chk.key: chk.val, "legacyFallback": isLegacy}
				maps.Copy(d, chk.extra)
				return nil, sappr.NewScopeMismatchError(sappr.ErrCodeScopeMismatch, "profile", prProf, chk.val, chk.msg, d)
			}
		}
	}
	if isAgent && prOwner != "" && callerTID != "" && callerTID != prOwner {
		return nil, sappr.NewScopeMismatchError(sappr.ErrCodeScopeMismatch, "owner_thread", prOwner, callerTID, fmt.Sprintf("Тред %s не совпадает с тредом-владельцем PR#%d (%s).", callerTID, pr.Number, prOwner),
			map[string]any{"prId": pr.ID, "prNumber": pr.Number, "ownerThreadId": prOwner, "callerThreadId": callerTID})
	}
	if isAgent && prOwner != "" && callerTID == "" {
		return nil, sappr.NewScopeMissingError(sappr.ErrCodeScopeMissing, "owner_thread", "Для доступа агента к PR требуется идентификатор треда (threadId).", map[string]any{"prId": pr.ID, "prNumber": pr.Number, "ownerThreadId": prOwner})
	}

	legacyCallerID, outCtx := "", ctx
	if isLegacy {
		if legacyCallerID = cmp.Or(callerTID, strings.TrimSpace(sappr.CallerThreadIDFromContext(ctx))); legacyCallerID != "" {
			outCtx = sappr.WithCallerThreadID(outCtx, legacyCallerID)
		}
	}
	missingProfile := func(k, v string) error {
		d := map[string]any{"prId": pr.ID, "legacyFallback": isLegacy}
		if k != "" {
			d[k] = v
		}
		return sappr.NewScopeMissingError(sappr.ErrCodeScopeMissing, "profile", "У SAP PR отсутствует profileId.", d)
	}
	missingBinding := func(code, tid string, legacy bool) error {
		return sappr.NewScopeMissingError(code, "binding", msgThreadProfileNotBound, map[string]any{"threadId": tid, "prId": pr.ID, "prProfileId": prProf, "legacyFallback": legacy})
	}
	wrapResolved := func(sc sappr.PRExecutionScope, rc *ResolvedContext) *ResolvedPRScope {
		return &ResolvedPRScope{PR: pr, Scope: sc, Context: rc, LegacyCallerID: legacyCallerID, Ctx: sappr.WithExecutionScope(outCtx, sc)}
	}
	if req.DeferExecutionBindingToJob {
		if prProf == "" {
			return nil, missingProfile("", "")
		}
		return &ResolvedPRScope{PR: pr, LegacyCallerID: legacyCallerID, Ctx: outCtx, Scope: sappr.PRExecutionScope{WorkspaceID: wsID, OwnerThreadID: effectivePROwnerThreadID(outCtx, pr), ProfileID: prProf, LegacyFallback: isLegacy}}, nil
	}
	resolveRec := func(tid string, rec *ThreadBindingRecord, ws *protocol.WorkspaceRef, legacy, needProf bool, missCode string) (*ResolvedPRScope, error) {
		if rec == nil || rec.Detached || strings.TrimSpace(rec.ProfileID) == "" {
			return nil, missingBinding(missCode, tid, legacy)
		}
		sc, rc, err := e.validateThreadBindingAgainstPR(outCtx, pr, ws, tid, rec, legacy, needProf)
		if err != nil {
			return nil, err
		}
		return wrapResolved(sc, rc), nil
	}
	fallbackWS := func() *protocol.WorkspaceRef {
		if req.BoundContext != nil {
			w := req.BoundContext.Workspace
			return &w
		}
		if foundWS, err := e.findLocalWorkspaceByID(outCtx, wsID); err == nil && foundWS != nil {
			return foundWS
		}
		return &protocol.WorkspaceRef{ID: wsID, Path: pr.WorktreePath}
	}

	effTID := effectivePROwnerThreadID(outCtx, pr)
	if mode == PRScopeExecute || req.RequireProfile || req.RequireCallerContext {
		if effTID == "" {
			return nil, sappr.NewScopeMissingError(ErrCodeThreadRequired, "owner_thread", msgThreadProfileNotBound, map[string]any{"prId": pr.ID, "prProfileId": prProf, "legacyFallback": isLegacy})
		}
		if prProf == "" {
			return nil, missingProfile("threadId", effTID)
		}
		if err := validatePinnedScopeHeader(outCtx, pr, wsID, effTID, prProf, isLegacy); err != nil {
			return nil, err
		}
		ws, err := e.findLocalWorkspaceByID(outCtx, wsID)
		if err != nil {
			return nil, err
		}
		var rec *ThreadBindingRecord
		if effTID == callerTID {
			rec, err = loadCallerRec()
		} else {
			rec, err = e.loadThreadBinding(outCtx, effTID)
		}
		if err != nil {
			return nil, err
		}
		return resolveRec(effTID, rec, ws, isLegacy, req.RequireProfile, ErrCodeProfileNotFound)
	}

	if prProf == "" {
		return nil, missingProfile("ownerThreadId", prOwner)
	}
	if err := validatePinnedScopeHeader(outCtx, pr, wsID, effTID, prProf, isLegacy); err != nil {
		return nil, err
	}
	if callerTID != "" && (isAgent || isLegacy || callerTID == prOwner) {
		rec, err := loadCallerRec()
		if err != nil {
			return nil, err
		}
		if rec != nil {
			return resolveRec(callerTID, rec, fallbackWS(), isLegacy, false, sappr.ErrCodeScopeMissing)
		}
		if req.BoundContext == nil {
			return nil, missingBinding(sappr.ErrCodeScopeMissing, callerTID, isLegacy)
		}
	}
	if req.BoundContext != nil {
		sc, err := e.validateBoundContextAgainstPR(outCtx, pr, req.BoundContext, callerTID, isLegacy)
		if err != nil {
			return nil, err
		}
		return wrapResolved(sc, req.BoundContext), nil
	}
	if mode == PRScopeWrite && prOwner != "" {
		if ownerRec, err := e.loadThreadBinding(outCtx, prOwner); err != nil {
			return nil, err
		} else if ownerRec != nil {
			return resolveRec(prOwner, ownerRec, fallbackWS(), false, false, sappr.ErrCodeScopeMissing)
		}
	}
	resolvedScope := sappr.PRExecutionScope{WorkspaceID: wsID, OwnerThreadID: prOwner, ProfileID: prProf, LegacyFallback: isLegacy}
	if expected, ok := sappr.ExecutionScopeFromContext(outCtx); ok {
		if err := expected.ValidateAgainst(resolvedScope); err != nil {
			return nil, err
		}
	}
	return &ResolvedPRScope{PR: pr, Scope: resolvedScope, LegacyCallerID: legacyCallerID, Ctx: outCtx}, nil
}

func validatePinnedScopeHeader(ctx context.Context, pr *sappr.SapPullRequest, wsID, tid, prProf string, isLegacy bool) error {
	expected, ok := sappr.ExecutionScopeFromContext(ctx)
	if !ok {
		return nil
	}
	if err := expected.ValidateAgainstPR(wsID, pr.OwnerThreadID, prProf); err != nil {
		return err
	}
	if expTID := strings.TrimSpace(expected.OwnerThreadID); expTID != "" && tid != "" && expTID != tid {
		return sappr.NewScopeMismatchError(sappr.ErrCodeScopeMismatch, "owner_thread", expTID, tid, "Тред привязки не совпадает с зафиксированной областью выполнения PR.", map[string]any{"prId": pr.ID, "legacyFallback": isLegacy})
	}
	return nil
}

func (e *Engine) workspaceMatchesPR(ctx context.Context, pr *sappr.SapPullRequest, rawWSOrPath string) bool {
	if pr == nil {
		return false
	}
	val, prWS := strings.TrimSpace(rawWSOrPath), strings.TrimSpace(pr.WorkspaceID)
	if val == "" || val == prWS || (pr.WorktreePath != "" && normalizeWorkspacePath(val) == normalizeWorkspacePath(pr.WorktreePath)) {
		return true
	}
	ws, err := e.agentWorkspaceForPath(ctx, val)
	return err == nil && strings.TrimSpace(ws.ID) == prWS
}

func (e *Engine) loadValidatedProfile(ctx context.Context, profID, savedFP string, notFoundDetails, unverifiedDetails, routeDetails map[string]any) (*LoadedSettings, ProfileRecord, string, error) {
	cfg, err := e.settingsMgr.Load(ctx)
	if err != nil {
		return nil, ProfileRecord{}, "", err
	}
	prof, ok := cfg.Profiles[profID]
	if !ok {
		return nil, ProfileRecord{}, "", sappr.NewScopeMissingError(ErrCodeProfileNotFound, "profile", msgProfileNotFound, notFoundDetails)
	}
	norm := normalizeLandscapeProfile(prof)
	if strings.EqualFold(strings.TrimSpace(norm.Verification), "unverified") {
		return nil, ProfileRecord{}, "", bindingError(ErrCodeProfileUnverified, msgProfileUnverified, unverifiedDetails)
	}
	resolvedFP := profileRouteFingerprint(norm)
	if savedFP != "" && resolvedFP != savedFP {
		return nil, ProfileRecord{}, "", sappr.NewScopeMismatchError(ErrCodeProfileRouteChanged, "route", savedFP, resolvedFP, msgProfileRouteChanged, routeDetails)
	}
	return cfg, norm, resolvedFP, nil
}

func (e *Engine) validateProfileRouteForPR(ctx context.Context, pr *sappr.SapPullRequest, tid, actualProf, savedFP, mismatchKey, mismatchMsg string, isLegacy bool) (sappr.PRExecutionScope, *LoadedSettings, ProfileRecord, error) {
	wsID, prProf := strings.TrimSpace(pr.WorkspaceID), strings.TrimSpace(pr.ProfileID)
	if actualProf != prProf {
		return sappr.PRExecutionScope{}, nil, ProfileRecord{}, sappr.NewScopeMismatchError(sappr.ErrCodeScopeMismatch, "profile", prProf, actualProf, mismatchMsg,
			map[string]any{"prId": pr.ID, "prProfileId": prProf, mismatchKey: actualProf, "threadId": tid, "legacyFallback": isLegacy})
	}
	cfg, norm, resolvedFP, err := e.loadValidatedProfile(ctx, actualProf, savedFP,
		map[string]any{"threadId": tid, "prId": pr.ID, "prProfileId": prProf, "bindingProfileId": actualProf, "legacyFallback": isLegacy},
		map[string]any{"threadId": tid, "profileId": actualProf, "prId": pr.ID},
		map[string]any{"threadId": tid, "profileId": actualProf, "prProfileId": prProf, "prId": pr.ID})
	if err != nil {
		return sappr.PRExecutionScope{}, nil, ProfileRecord{}, err
	}
	sc := sappr.PRExecutionScope{WorkspaceID: wsID, OwnerThreadID: tid, ProfileID: actualProf, RouteFingerprint: resolvedFP, System: norm.System, Client: norm.Client, LegacyFallback: isLegacy}
	if expected, ok := sappr.ExecutionScopeFromContext(ctx); ok {
		if err := expected.ValidateAgainst(sc); err != nil {
			return sappr.PRExecutionScope{}, nil, ProfileRecord{}, err
		}
	}
	return sc, cfg, norm, nil
}

func (e *Engine) validateThreadBindingAgainstPR(ctx context.Context, pr *sappr.SapPullRequest, ws *protocol.WorkspaceRef, tid string, rec *ThreadBindingRecord, isLegacy, requireProfile bool) (sappr.PRExecutionScope, *ResolvedContext, error) {
	tp := strings.TrimSpace(rec.ProfileID)
	sc, cfg, norm, err := e.validateProfileRouteForPR(ctx, pr, tid, tp, rec.RouteFingerprint, "threadProfileId", fmt.Sprintf("Профиль треда %s (%s) не совпадает с профилем PR (%s).", tid, tp, strings.TrimSpace(pr.ProfileID)), isLegacy)
	if err != nil {
		return sappr.PRExecutionScope{}, nil, err
	}
	var wsVal protocol.WorkspaceRef
	if ws != nil {
		wsVal = *ws
	}
	rc := &ResolvedContext{Workspace: wsVal, Saved: rec.toWorkspaceBinding(cfg), ThreadID: tid}
	if !requireProfile {
		return sc, rc, nil
	}
	resolvedProfile, err := e.settingsMgr.CredentialsFor(ctx, norm, false)
	if err != nil {
		return sappr.PRExecutionScope{}, nil, err
	}
	rc.Profile, rc.TimeoutMs = &resolvedProfile, e.settingsMgr.TimeoutMs(cfg)
	return sc, rc, nil
}

func (e *Engine) validateBoundContextAgainstPR(ctx context.Context, pr *sappr.SapPullRequest, rc *ResolvedContext, tid string, isLegacy bool) (sappr.PRExecutionScope, error) {
	if rc == nil || rc.Saved.Detached || strings.TrimSpace(rc.Saved.Profile.ID) == "" {
		return sappr.PRExecutionScope{}, sappr.NewScopeMissingError(sappr.ErrCodeScopeMissing, "binding", msgThreadProfileNotBound, map[string]any{"threadId": tid, "prId": pr.ID, "prProfileId": strings.TrimSpace(pr.ProfileID), "legacyFallback": isLegacy})
	}
	bp, savedFP := strings.TrimSpace(rc.Saved.Profile.ID), ""
	if strings.TrimSpace(rc.Saved.Profile.BaseURL) != "" {
		savedFP = bindingRouteFingerprint(rc.Saved.Profile.System, rc.Saved.Profile.Client, rc.Saved.Profile.BaseURL)
	}
	sc, _, _, err := e.validateProfileRouteForPR(ctx, pr, tid, bp, savedFP, "boundProfileId", fmt.Sprintf("Привязанный SAP-профиль %s не совпадает с профилем PR (%s).", bp, strings.TrimSpace(pr.ProfileID)), isLegacy)
	return sc, err
}

func (e *Engine) resolvePRScopeContext(ctx context.Context, pr *sappr.SapPullRequest, requireProfile bool) (sappr.PRExecutionScope, *ResolvedContext, error) {
	resolved, err := e.ResolvePRInScope(ctx, PRScopeRequest{PR: pr, Mode: PRScopeExecute, RequireProfile: requireProfile, RequireCallerContext: true})
	if err != nil {
		return sappr.PRExecutionScope{}, nil, err
	}
	return resolved.Scope, resolved.Context, nil
}

func (e *Engine) resolvePRThreadContext(ctx context.Context, pr *sappr.SapPullRequest, requireProfile bool) (*ResolvedContext, error) {
	_, rc, err := e.resolvePRScopeContext(ctx, pr, requireProfile)
	return rc, err
}

func (b *engineMergeBackend) ResolveExecutionScope(ctx context.Context, pr *sappr.SapPullRequest) (sappr.PRExecutionScope, error) {
	sc, _, err := b.engine.resolvePRScopeContext(ctx, pr, true)
	return sc, err
}

func (b *engineMergeBackend) loadOpContext(ctx context.Context, pr *sappr.SapPullRequest) (*operations.WorkspaceContext, error) {
	rc, err := b.engine.resolvePRThreadContext(ctx, pr, true)
	if err != nil {
		return nil, err
	}
	return rc.toOperationsContext(), nil
}

func (b *engineMergeBackend) loadWriteOpContext(ctx context.Context, pr *sappr.SapPullRequest, opName string) (*operations.WorkspaceContext, error) {
	_, rc, err := b.engine.resolvePRScopeContext(ctx, pr, true)
	if err != nil {
		return nil, err
	}
	if err := b.engine.assertWriteTargetAllowed(rc.Profile, pr.BaseEnv, opName); err != nil {
		return nil, err
	}
	return rc.toOperationsContext(), nil
}

// --- Foreign lock & transport helpers ---

type foreignLockInfo struct {
	Foreign, Locked, OwnLock                                 bool
	ForeignTransport, ForeignTask, ForeignOwner, ForeignText string
	Kind, Method, Part                                       string
}

func (e *Engine) lookupTransportText(ctx context.Context, rc *ResolvedContext, cache map[string]string, trkorr string) string {
	tr := strings.ToUpper(strings.TrimSpace(trkorr))
	if tr == "" {
		return ""
	}
	if text, ok := cache[tr]; ok {
		return text
	}
	text := ""
	if rc != nil && e.sapBridge != nil {
		if trRes, err := e.sapBridge.ReadTool(ctx, rc.toViewsContext().Profile, "sap_get_transport", map[string]any{"transport": tr, "headerOnly": true}); err == nil && trRes != nil {
			hdr, _ := trRes["header"].(map[string]any)
			text = strings.TrimSpace(cmp.Or(strFromMap(hdr, "text"), strFromMap(hdr, "as4text"), strFromMap(hdr, "description"), strFromMap(trRes, "text"), strFromMap(trRes, "as4text"), strFromMap(trRes, "description")))
		}
	}
	if cache != nil {
		cache[tr] = text
	}
	return text
}

func (e *Engine) ownTransportsForPR(ctx context.Context, pr *sappr.SapPullRequest, rc *ResolvedContext) map[string]bool {
	out := map[string]bool{}
	add := func(raw string) {
		if tr := strings.ToUpper(strings.TrimSpace(raw)); tr != "" && !strings.HasPrefix(tr, "$") {
			out[tr] = true
		}
	}
	if pr != nil {
		add(pr.ResolvedTransport)
		add(pr.RequestedTransport)
		if strings.TrimSpace(pr.RequestedTransport) == sappr.InheritParentTransport && strings.TrimSpace(pr.DependsOn) != "" && e != nil && e.prMgr != nil {
			if parent, err := e.prMgr.Get(ctx, pr.DependsOn); err == nil && parent != nil {
				add(parent.ResolvedTransport)
			}
		}
	}
	if rc != nil {
		for _, tr := range rc.Saved.Transports {
			add(tr)
		}
	}
	return out
}

func detectForeignLockForStep(status map[string]any, ownTransports map[string]bool, step sappr.MergeStep) foreignLockInfo {
	var info foreignLockInfo
	if status == nil {
		return info
	}
	info.Method = sappr.StepMethod(step)
	if occ, ok := status["occupancy"].(map[string]any); ok {
		if entries, err := operations.CTSRows(occ); err == nil {
			var foreign []operations.CTSEntry
			for _, ent := range entries {
				tr, task := strings.ToUpper(strings.TrimSpace(ent.Trkorr)), ""
				if ent.Task != nil {
					task = strings.ToUpper(strings.TrimSpace(*ent.Task))
				}
				if ent.Modifiable && tr != "" && !ownTransports[tr] && (task == "" || !ownTransports[task]) {
					foreign = append(foreign, ent)
				}
			}
			if info.Method != "" {
				foreignMaps := make([]any, 0, len(foreign))
				for _, ent := range foreign {
					m := map[string]any{"trkorr": ent.Trkorr, "task": nil, "owner": ent.Owner, "text": ent.Text, "modifiable": true, "part": nil}
					if ent.Part != nil {
						m["part"] = *ent.Part
					}
					if ent.Task != nil {
						m["task"] = *ent.Task
					}
					foreignMaps = append(foreignMaps, m)
				}
				foreignStatus := map[string]any{"occupancy": map[string]any{"supported": occ["supported"], "packageName": occ["packageName"], "entries": foreignMaps}, "locks": map[string]any{"locked": false, "own": false}}
				if _, admErr := operations.CheckCTSAdmission(operations.CTSAdmissionInput{
					Status: foreignStatus, Target: map[string]any{"type": step.ObjectType, "name": step.ObjectName, "method": info.Method},
					Mode: "method", Method: info.Method, Parts: []string{"METH " + info.Method}, AllowLocked: true,
				}); admErr != nil {
					info.Foreign, info.Kind = true, "cts"
					if se, ok := operations.AsSAPError(admErr); ok && se.SAPCode == "TRANSPORT_CONFLICT" {
						info.ForeignTransport, info.ForeignTask = strings.ToUpper(strings.TrimSpace(strFromMap(se.Details, "transport"))), strings.ToUpper(strings.TrimSpace(strFromMap(se.Details, "task")))
						info.ForeignOwner, info.ForeignText = strings.TrimSpace(strFromMap(se.Details, "owner")), strings.TrimSpace(strFromMap(se.Details, "text"))
						info.Part = cmp.Or(strings.TrimSpace(strFromMap(se.Details, "conflictingPart")), strings.TrimSpace(strFromMap(se.Details, "part")))
					} else {
						info.ForeignText = admErr.Error()
					}
				}
			} else if len(foreign) > 0 {
				ent := foreign[0]
				info.Foreign, info.Kind, info.ForeignTransport, info.ForeignOwner, info.ForeignText = true, "cts", strings.ToUpper(strings.TrimSpace(ent.Trkorr)), strings.TrimSpace(ent.Owner), strings.TrimSpace(ent.Text)
				if ent.Task != nil {
					info.ForeignTask = strings.ToUpper(strings.TrimSpace(*ent.Task))
				}
			}
		} else if tr := strings.ToUpper(strings.TrimSpace(cmp.Or(strFromMap(occ, "request"), strFromMap(occ, "trkorr")))); tr != "" && !ownTransports[tr] {
			info.Foreign, info.Kind, info.ForeignTransport, info.ForeignOwner = true, "cts", tr, strings.TrimSpace(strFromMap(occ, "owner"))
		}
	}
	if locks, ok := status["locks"].(map[string]any); ok && boolFromMap(locks, "locked") {
		info.Locked = true
		if boolFromMap(locks, "own") {
			info.OwnLock = true
		} else {
			info.Foreign = true
			if info.ForeignTransport == "" {
				info.Kind, info.ForeignOwner, info.ForeignText = "sm12", strings.TrimSpace(strFromMap(locks, "owner")), "SM12 editor lock"
			}
		}
	}
	return info
}

func foreignLockConflictEntry(step sappr.MergeStep, lockInfo foreignLockInfo) map[string]any {
	kind := lockInfo.Kind
	if kind == "" {
		kind = "sm12"
		if lockInfo.ForeignTransport != "" {
			kind = "cts"
		}
	}
	text := strings.TrimSpace(lockInfo.ForeignText)
	if kind == "sm12" && text == "" {
		text = "SM12 editor lock"
	}
	entry := map[string]any{
		"object": step.ObjectKey, "objectKey": step.ObjectKey, "objectType": step.ObjectType, "objectName": step.ObjectName,
		"type": step.ObjectType, "name": step.ObjectName, "transport": lockInfo.ForeignTransport,
		"task": lockInfo.ForeignTask, "owner": lockInfo.ForeignOwner, "text": text, "kind": kind,
	}
	if method := cmp.Or(lockInfo.Method, sappr.StepMethod(step)); method != "" {
		entry["method"] = method
	}
	if lockInfo.Part != "" {
		entry["part"] = lockInfo.Part
	}
	return entry
}

func formatForeignLockConflicts(conflicts []map[string]any) (string, map[string]any) {
	de := sappr.BuildLockedObjectsDomainError(conflicts)
	return de.Message, de.Details
}

// --- Auto-sync, baseline & ETag reading ---

func (e *Engine) extractStepTargetLines(ctx context.Context, pr *sappr.SapPullRequest, step sappr.MergeStep) ([]string, bool, error) {
	if pr == nil {
		return nil, false, nil
	}
	_, args := parseMergeStepRaw(step)
	target, err := sappr.ResolveEffectiveTarget(ctx, sappr.EffectiveTargetRequest{PR: pr, Path: step.Path, Method: sappr.StepMethod(step), InlineArgs: args, ReadBlob: e.prBlobReader()})
	if err != nil || !target.Found {
		return nil, false, err
	}
	return target.Lines, true, nil
}

func (e *Engine) readStepBaseBlob(ctx context.Context, pr *sappr.SapPullRequest, step sappr.MergeStep) ([]byte, bool) {
	if pr == nil || e.prMgr == nil || len(pr.BaseBaseline) == 0 {
		return nil, false
	}
	if normPath := normalizeStepPath(step.Path); normPath != "" {
		if sha, ok := lookupFileSHA(pr.BaseBaseline, normPath); ok && sha != "" {
			if data, err := e.prMgr.ReadBlob(ctx, sha); err == nil {
				return data, true
			}
		}
	}
	return nil, false
}

func (e *Engine) extractStepBaseLines(ctx context.Context, pr *sappr.SapPullRequest, step sappr.MergeStep) ([]string, bool) {
	if data, ok := e.readStepBaseBlob(ctx, pr, step); ok && len(data) > 0 {
		return sappr.SplitTextLines(string(data)), true
	}
	return nil, false
}

func (e *Engine) stepBaseIsEmptyOrCommentOnlyClassPart(ctx context.Context, pr *sappr.SapPullRequest, step sappr.MergeStep) bool {
	data, ok := e.readStepBaseBlob(ctx, pr, step)
	return ok && (len(data) == 0 || !classPartHasABAPCodeLine(sappr.SplitTextLines(string(data))))
}

func lookupPropagatedStepETag(pr *sappr.SapPullRequest, ts typedStepTarget) string {
	if pr == nil || len(pr.StepBaseETags) == 0 {
		return ""
	}
	pick := func(keys ...string) string {
		for _, k := range keys {
			if k != "" {
				if v := strings.TrimSpace(pr.StepBaseETags[k]); !isPlaceholderETag(v) {
					return v
				}
			}
		}
		return ""
	}
	if ts.isPart {
		return pick(ts.partKey, ts.normPath)
	}
	if ts.opName == "sap_write_ddic" || ts.opName == "sap_patch_structure" {
		keys := []string{ts.step.ObjectKey}
		if ts.objName != "" {
			if ts.ddicType != "" {
				keys = append(keys, ts.ddicType+":"+ts.objName, sappr.CanonicalObjectKey(ts.ddicType, ts.objName))
			}
			if rawType := strings.ToUpper(strings.TrimSpace(cmp.Or(strFromMap(ts.args, "type"), ts.step.ObjectType))); rawType != "" {
				keys = append(keys, rawType+":"+ts.objName, sappr.CanonicalObjectKey(rawType, ts.objName))
			}
			keys = append(keys, "DDIC:"+ts.objName)
		}
		return pick(append(keys, ts.normPath)...)
	}
	return ""
}

func (e *Engine) tryAutoSyncStepETag(ctx context.Context, pr *sappr.SapPullRequest, step sappr.MergeStep, currentETag string, currentLines []string) (bool, error, *sappr.SapPullRequest) {
	ts := parseTypedStep(step)
	isDDICWrite := ts.opName == "sap_write_ddic" || ts.opName == "sap_patch_structure"
	propagatedETag := lookupPropagatedStepETag(pr, ts)
	propagatedMatchesSAP := propagatedETag != "" && currentETag != "" && strings.EqualFold(propagatedETag, currentETag)

	targetLines, hasTarget, targetErr := e.extractStepTargetLines(ctx, pr, step)
	if targetErr != nil {
		return false, targetErr, nil
	}
	baseLines, hasBase := e.extractStepBaseLines(ctx, pr, step)

	var mergedLines []string
	var conflict bool
	switch {
	case (ts.isPart || isDDICWrite) && propagatedMatchesSAP,
		hasTarget && len(currentLines) > 0 && linesMatchForReconcile(step.ObjectType, step.ObjectName, targetLines, currentLines),
		hasBase && len(currentLines) > 0 && linesMatchForReconcile(step.ObjectType, step.ObjectName, baseLines, currentLines):
		mergedLines = targetLines
	case hasTarget && len(currentLines) > 0:
		mergedLines, conflict = sappr.MergeLines3Way(baseLines, currentLines, targetLines)
	default:
		conflict = true
	}

	staleErr := func(msg string) (bool, error, *sappr.SapPullRequest) {
		return false, sappr.NewDomainError("STALE_SOURCE", msg, staleSourceDetails(step, map[string]any{
			"blockedReason": "conflict", "conflictingObjects": []string{step.ObjectKey}, "expectedEtag": step.ExpectedETag, "actualEtag": currentETag,
		})), nil
	}
	if conflict {
		return staleErr(fmt.Sprintf("Объект %s изменён в SAP: текстовый конфликт с правками PR (ожидался ETag %s, фактический %s). Разрешите конфликт или выполните ручную синхронизацию sap.pr.syncBaseline.", step.ObjectKey, step.ExpectedETag, currentETag))
	}
	if ts.isPart && ts.normPath == "" && ts.partKey == "" {
		return staleErr(fmt.Sprintf("Не удалось автоматически синхронизировать ETag части класса %s без пути файла.", step.ObjectKey))
	}

	newETags := make(map[string]string, 3)
	if ts.normPath != "" {
		newETags[ts.normPath] = currentETag
	}
	if ts.isPart {
		if ts.partKey != "" {
			newETags[ts.partKey] = currentETag
		}
	} else {
		if step.ObjectKey != "" {
			newETags[step.ObjectKey] = currentETag
		}
		if isDDICWrite && ts.ddicType != "" && ts.objName != "" {
			newETags[ts.ddicType+":"+ts.objName] = currentETag
		}
	}
	var newBaseFiles, newTargetFiles map[string][]byte
	if ts.normPath != "" && len(currentLines) > 0 {
		newBaseFiles = map[string][]byte{ts.normPath: []byte(strings.Join(currentLines, "\n") + "\n")}
		if hasTarget && len(mergedLines) > 0 && !sappr.LinesEqualNormalized(mergedLines, targetLines) {
			newTargetFiles = map[string][]byte{ts.normPath: []byte(strings.Join(mergedLines, "\n") + "\n")}
		}
	}
	if _, _, sErr := e.resolvePRScopeContext(ctx, pr, false); sErr != nil {
		return false, sErr, nil
	}
	if block := sappr.ActiveRecoveryBlock(pr); block != nil {
		return false, sappr.NewPendingPublicationError(pr, block, "auto_sync_baseline"), nil
	}
	updated, err := e.prMgr.AutoSyncBaseline(ctx, pr.ID, newBaseFiles, newTargetFiles, newETags)
	if err != nil {
		return false, err, nil
	}
	if step.ObjectKey != "" && strings.TrimSpace(updated.WorkspaceID) != "" && (!ts.isPart || ts.normPath != "") {
		scope, _, sErr := e.resolvePRScopeContext(ctx, updated, false)
		if sErr != nil {
			return false, sErr, nil
		}
		if uErr := e.updateBindingBaselineETags(ctx, scope, []sappr.StepWriteResult{{StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: ts.normPath, IsClassPart: ts.isPart, ActualETag: currentETag}}); uErr != nil {
			return false, uErr, nil
		}
	}
	return true, nil, updated
}

func (e *Engine) readStepCurrentETagAndLines(ctx context.Context, opCtx *operations.WorkspaceContext, step sappr.MergeStep) (string, []string, int, error) {
	ts := parseTypedStep(step)
	switch {
	case ts.opName == "sap_write_class_part":
		if ts.part == "" || ts.objName == "" {
			return "", nil, 0, nil
		}
		m, err := e.readSAPClassPart(ctx, opCtx, ts.objName, ts.part)
		if err != nil {
			return "", nil, 1, err
		}
		lines, _ := toStringSliceAny(m["lines"])
		return extractResultETag(m), lines, 1, nil
	case ts.opName == "sap_write_ddic" || ts.opName == "sap_patch_structure" || ts.opName == "sap_delete_ddic":
		if !ts.isDDIC || ts.objName == "" {
			return "", nil, 0, nil
		}
		m, err := e.callSAPMap(ctx, opCtx, "", "sap_read_ddic", map[string]any{"type": ts.ddicType, "name": ts.objName})
		if err != nil {
			return "", nil, 1, err
		}
		return extractResultETag(m), nil, 1, nil
	case ts.isSource && strings.TrimSpace(step.ObjectName) != "":
		readArgs := map[string]any{"type": ts.sourceType, "name": step.ObjectName}
		if ts.method != "" && ts.sourceType == "CLASS" {
			readArgs["method"] = ts.method
		}
		m, err := e.callSAPMap(ctx, opCtx, "", "sap_read_source", readArgs)
		if err != nil {
			return "", nil, 1, err
		}
		lines, _ := toStringSliceAny(m["lines"])
		return extractResultETag(m), lines, 1, nil
	default:
		return "", nil, 0, nil
	}
}

func (e *Engine) readStepCurrentETag(ctx context.Context, opCtx *operations.WorkspaceContext, step sappr.MergeStep) (string, int, error) {
	et, _, calls, err := e.readStepCurrentETagAndLines(ctx, opCtx, step)
	return et, calls, err
}

func trimRightMethodLines(lines []string) []string {
	return mapSlice(lines, func(l string) string { return strings.TrimRight(l, " \t\r") })
}

func methodBlocksMatch(remoteLines, refBlock []string, method string) bool {
	if len(remoteLines) < 2 || len(refBlock) < 2 {
		return false
	}
	if _, err := abap.MethodPayload(remoteLines, refBlock, refBlock, method); err == nil {
		return true
	}
	_, err := abap.MethodPayload(trimRightMethodLines(remoteLines), trimRightMethodLines(refBlock), trimRightMethodLines(refBlock), method)
	return err == nil
}

func (e *Engine) extractStepBaseMethodBlock(ctx context.Context, pr *sappr.SapPullRequest, step sappr.MergeStep, method string) ([]string, bool) {
	if baseLines, ok := e.extractStepBaseLines(ctx, pr, step); ok && len(baseLines) > 0 {
		if parsed, err := abap.ClassMethods(baseLines); err == nil {
			block, found := parsed.Methods[strings.ToUpper(strings.TrimSpace(method))]
			return block, found && len(block) >= 2
		}
	}
	return nil, false
}

func (e *Engine) verifyLazyMethodBaseline(ctx context.Context, pr *sappr.SapPullRequest, step sappr.MergeStep, method, currentETag string, currentLines []string) error {
	if strings.TrimSpace(currentETag) == "" {
		return sappr.NewDomainError("STALE_SOURCE", fmt.Sprintf("SAP не вернул ETag метода %s.%s для безопасной проверки baseline.", step.ObjectKey, method), staleSourceDetails(step, map[string]any{"method": method, "path": step.Path}))
	}
	baseBlock, hasBase := e.extractStepBaseMethodBlock(ctx, pr, step, method)
	if !hasBase {
		return sappr.NewDomainError("STALE_SOURCE", fmt.Sprintf("Не удалось сверить метод %s.%s в SAP с git baseline before (отсутствует базовый снимок метода).", step.ObjectKey, method), staleSourceDetails(step, map[string]any{"method": method, "path": step.Path, "actualEtag": currentETag}))
	}
	if !methodBlocksMatch(currentLines, baseBlock, method) {
		return sappr.NewDomainError("STALE_SOURCE", fmt.Sprintf("Метод %s.%s изменён в SAP относительно git baseline before (ETag %s). Публикация заблокирована, чтобы не перезаписать чужие правки.", step.ObjectKey, method, currentETag),
			staleSourceDetails(step, map[string]any{"blockedReason": "conflict", "conflictingObjects": []string{step.ObjectKey}, "method": method, "path": step.Path, "expectedEtag": "", "actualEtag": currentETag}))
	}
	return nil
}

func leadingMethodIndent(line string) string {
	return line[:len(line)-len(strings.TrimLeft(line, " \t"))]
}

func isMethodWrapperLines(lines []string) bool {
	if len(lines) < 2 {
		return false
	}
	first, last := strings.ToUpper(strings.TrimSpace(lines[0])), strings.ToUpper(strings.TrimSpace(lines[len(lines)-1]))
	return strings.HasPrefix(first, "METHOD ") && strings.HasSuffix(first, ".") && strings.HasSuffix(last, ".") && strings.TrimSpace(strings.TrimSuffix(last, ".")) == "ENDMETHOD"
}

func adaptMethodLinesIndent(remoteLines, localBlock []string) ([]string, bool) {
	if !isMethodWrapperLines(remoteLines) || !isMethodWrapperLines(localBlock) {
		return nil, false
	}
	fullIndent, methodIndent := leadingMethodIndent(localBlock[0]), leadingMethodIndent(remoteLines[0])
	payload := append(make([]string, 0, len(localBlock)), remoteLines[0])
	for _, line := range localBlock[1 : len(localBlock)-1] {
		if fullIndent == methodIndent || line == "" || strings.HasPrefix(line, "*") {
			payload = append(payload, line)
		} else if !strings.HasPrefix(line, fullIndent) {
			return nil, false
		} else {
			payload = append(payload, methodIndent+line[len(fullIndent):])
		}
	}
	return append(payload, remoteLines[len(remoteLines)-1]), true
}

func (e *Engine) alignMethodPayloadForWrite(ctx context.Context, opCtx *operations.WorkspaceContext, pr *sappr.SapPullRequest, step sappr.MergeStep, method string, target sappr.EffectiveTarget) (string, error) {
	remoteETag, remoteLines, _, err := e.readStepCurrentETagAndLines(ctx, opCtx, step)
	if err != nil {
		return "", err
	}
	if step.ExpectedETag == "" && target.Origin != sappr.EffectiveTargetOriginInline {
		if baseBlock, hasBase := e.extractStepBaseMethodBlock(ctx, pr, step, method); hasBase {
			if payload, pErr := abap.MethodPayload(remoteLines, baseBlock, target.Lines, method); pErr == nil {
				return abap.SourceText(payload), nil
			}
			if payload, pErr := abap.MethodPayload(trimRightMethodLines(remoteLines), trimRightMethodLines(baseBlock), trimRightMethodLines(target.Lines), method); pErr == nil {
				return abap.SourceText(payload), nil
			}
			return "", sappr.NewDomainError("STALE_SOURCE", fmt.Sprintf("Метод %s.%s в SAP изменился относительно git baseline before (ETag %s).", step.ObjectKey, method, remoteETag), staleSourceDetails(step, map[string]any{"method": method, "path": step.Path, "actualEtag": remoteETag}))
		}
	}
	if payload, ok := adaptMethodLinesIndent(remoteLines, target.Lines); ok {
		return abap.SourceText(payload), nil
	}
	return target.Source, nil
}

func formatReadableSapError(err error) string {
	if err == nil {
		return ""
	}
	var kept []string
	for _, line := range strings.Split(strings.TrimSpace(err.Error()), "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}
		if strings.HasPrefix(trimmed, "goroutine ") || strings.HasPrefix(trimmed, "at ") || strings.HasPrefix(trimmed, "panic:") || strings.HasPrefix(trimmed, "created by ") || strings.Contains(trimmed, ".go:") {
			break
		}
		if kept = append(kept, trimmed); len(kept) >= 4 {
			break
		}
	}
	if len(kept) == 0 {
		return "ошибка обращения к SAP"
	}
	out := strings.Join(kept, " ")
	if utf8.RuneCountInString(out) > 400 {
		return string([]rune(out)[:400]) + "..."
	}
	return out
}

// --- MergeBackend preflight, workbench tasks & syntax/arch ---

func (b *engineMergeBackend) PreflightStep(ctx context.Context, _ *jobs.JobContext, pr *sappr.SapPullRequest, step sappr.MergeStep) (*sappr.StepPreflightResult, error) {
	scope, rc, err := b.engine.resolvePRScopeContext(ctx, pr, true)
	if err != nil {
		return nil, err
	}
	ctx = sappr.WithExecutionScope(ctx, scope)
	opCtx, ts := rc.toOperationsContext(), parseTypedStep(step)
	if ts.opName == "sap_create_transport_task" {
		pickTR := func(s string) string {
			if t := strings.TrimSpace(s); t != "" && !operations.IsNewTransportSentinel(t) {
				return t
			}
			return ""
		}
		tr := cmp.Or(pickTR(strFromMap(ts.args, "transport")), pickTR(pr.ResolvedTransport), pickTR(pr.RequestedTransport))
		httpCalls := 0
		if _, sErr := b.engine.sapBridge.Run(ctx, opCtx, "", operations.SessionOptions{}, func(sctx context.Context, sess *operations.Session) (any, error) {
			if tr != "" {
				httpCalls++
				if _, err := sess.Call(sctx, "sap_workbench_tasks", map[string]any{"transport": tr}); err != nil {
					return nil, err
				}
			}
			if sess.CheckOperationSupport != nil {
				httpCalls++
				return nil, sess.CheckOperationSupport(sctx, ts.opName, cmp.Or(tr, "DEVK000000"))
			}
			return nil, nil
		}); sErr != nil {
			return nil, sErr
		}
		return &sappr.StepPreflightResult{ObjectKey: step.ObjectKey, HTTPCalls: httpCalls}, nil
	}
	if isNonObjectPreflightStep(ts.opName, step) {
		return &sappr.StepPreflightResult{ObjectKey: step.ObjectKey}, nil
	}
	if ts.opName == "sap_write_source" && strings.EqualFold(step.ExpectedETag, "new") {
		return &sappr.StepPreflightResult{ObjectKey: step.ObjectKey, SkipBufferHint: true}, nil
	}
	status, lockInfo, _, err := b.engine.checkStepStatusAndLock(ctx, opCtx, rc, pr, step, ts, b.engine.ownTransportsForPR(ctx, pr, rc), nil, ts.statusType, true)
	if err != nil {
		return nil, err
	}
	res := &sappr.StepPreflightResult{ObjectKey: step.ObjectKey, Method: ts.method, HTTPCalls: 1, SkipBufferHint: true}
	if lockInfo.Foreign {
		res.ForeignPart, res.ForeignOwner, res.ForeignText = lockInfo.Part, lockInfo.ForeignOwner, lockInfo.ForeignText
		if lockInfo.ForeignTransport != "" {
			res.ForeignTRKORR, res.ForeignTask = lockInfo.ForeignTransport, lockInfo.ForeignTask
		} else {
			res.Locked = true
		}
		return res, nil
	}
	if ts.method != "" {
		et, lines, extraCalls, rErr := b.engine.readStepCurrentETagAndLines(ctx, opCtx, step)
		res.CurrentETag, res.HTTPCalls = et, res.HTTPCalls+extraCalls
		if rErr != nil {
			return nil, rErr
		}
		return res, b.engine.verifyMethodStepETag(ctx, pr, step, ts.method, et, lines)
	}
	res.CurrentETag = strFromMap(status, "etag")
	if step.ExpectedETag == "" || strings.EqualFold(step.ExpectedETag, "new") {
		return res, nil
	}
	var rawReadErr error
	et, _, synced, _, vErr := b.engine.verifyRegularStepETag(ctx, pr, step, res.CurrentETag, func() (string, []string, error) {
		e2, lines, calls, rErr := b.engine.readStepCurrentETagAndLines(ctx, opCtx, step)
		res.HTTPCalls += calls
		rawReadErr = rErr
		return e2, lines, rErr
	})
	res.CurrentETag = cmp.Or(et, res.CurrentETag)
	if synced {
		res.SyncedETag = res.CurrentETag
		return res, nil
	}
	return res, cmp.Or(rawReadErr, vErr)
}

func (b *engineMergeBackend) VerifyWorkbenchTasks(ctx context.Context, _ *jobs.JobContext, pr *sappr.SapPullRequest, transport string) error {
	opCtx, err := b.loadOpContext(ctx, pr)
	if err != nil {
		return err
	}
	rawNeedCreate, err := b.engine.sapBridge.Run(ctx, opCtx, "", operations.SessionOptions{}, func(sctx context.Context, sess *operations.Session) (any, error) {
		raw, callErr := sess.Call(sctx, "sap_workbench_tasks", map[string]any{"transport": transport})
		if callErr != nil {
			return false, callErr
		}
		_, vErr := operations.VerifyWorkbenchTasks(sctx, func(context.Context, string, map[string]any) (any, error) { return raw, nil }, transport)
		if vErr == nil {
			return false, nil
		}
		se, ok := operations.AsSAPError(vErr)
		res, _ := raw.(map[string]any)
		user := strings.TrimSpace(strFromMap(res, "user"))
		tasks, tasksOK := toStringSliceAny(res["tasks"])
		if !ok || se.SAPCode != "OWN_TASK_REQUIRED" || res == nil || strFromMap(res, "transport") != transport || user == "" || !tasksOK || len(tasks) != 0 {
			return false, vErr
		}
		reqOwner, reqType, reqStatus := strings.TrimSpace(strFromMap(res, "owner")), strings.TrimSpace(strFromMap(res, "type")), strings.TrimSpace(strFromMap(res, "status"))
		if reqOwner == "" {
			hdrRaw, hdrErr := sess.Call(sctx, "sap_get_transport", map[string]any{"transport": transport, "headerOnly": true})
			if hdrErr != nil {
				return false, vErr
			}
			hdrResp, _ := hdrRaw.(map[string]any)
			hdr, _ := hdrResp["header"].(map[string]any)
			if hdr == nil {
				hdr = hdrResp
			}
			reqOwner = strings.TrimSpace(cmp.Or(strFromMap(hdr, "owner"), strFromMap(hdr, "user"), strFromMap(hdr, "as4user")))
			reqType = strings.TrimSpace(cmp.Or(reqType, strFromMap(hdr, "type"), strFromMap(hdr, "trfunction")))
			reqStatus = strings.TrimSpace(cmp.Or(reqStatus, strFromMap(hdr, "status"), strFromMap(hdr, "trstatus")))
		}
		if (reqStatus != "" && !strings.EqualFold(reqStatus, "D")) || (reqType != "" && !strings.EqualFold(reqType, "K")) || !strings.EqualFold(reqOwner, user) {
			return false, vErr
		}
		return true, nil
	})
	if err != nil {
		return err
	}
	if needCreate, _ := rawNeedCreate.(bool); !needCreate {
		return nil
	}
	_, err = b.engine.sapBridge.Run(ctx, opCtx, "sap_create_transport_task", operations.SessionOptions{}, func(sctx context.Context, sess *operations.Session) (any, error) {
		if _, err := sess.Call(sctx, "sap_create_transport_task", map[string]any{"transport": transport}); err != nil {
			return nil, err
		}
		return operations.VerifyWorkbenchTasks(sctx, func(cctx context.Context, name string, a map[string]any) (any, error) {
			return sess.Call(cctx, name, a)
		}, transport)
	})
	return err
}

func (b *engineMergeBackend) RunSyntaxAndATC(ctx context.Context, jc *jobs.JobContext, pr *sappr.SapPullRequest, steps []sappr.MergeStep) error {
	scope, rc, rcErr := b.engine.resolvePRScopeContext(ctx, pr, true)
	checkCtx := ctx
	if rcErr == nil {
		checkCtx = sappr.WithExecutionScope(ctx, scope)
	}
	var snap map[string]string
	if pr != nil {
		snap = maps.Clone(pr.SyncedTargetFiles)
	}
	chk, err := b.engine.evaluateSyntaxAndArch(checkCtx, pr, rc, rcErr, snap, steps, time.Now().UTC().Format(time.RFC3339Nano), jc)
	if err != nil {
		return err
	}
	if chk.Status == sappr.CheckStatusFailure || chk.Blocking {
		return sappr.NewDomainError("ABAP_SYNTAX_ERROR", chk.Summary, chk.Details)
	}
	return nil
}

func (e *Engine) evaluateSyntaxAndArch(ctx context.Context, pr *sappr.SapPullRequest, rc *ResolvedContext, rcErr error, syncedSnap map[string]string, steps []sappr.MergeStep, now string, jc *jobs.JobContext) (sappr.SapPrCheck, error) {
	var headCommitOID, prProfileID, prID string
	var head *sappr.SapPrCommit
	if pr != nil {
		headCommitOID, prProfileID, prID, head = pr.HeadCommitOID, pr.ProfileID, pr.ID, pr.HeadCommit()
	}
	failCheck := func(reason, summary string, details map[string]any, retErr error) (sappr.SapPrCheck, error) {
		return sappr.SapPrCheck{Kind: sappr.CheckKindSyntaxArch, Status: sappr.CheckStatusFailure, Reason: reason, Summary: summary, Blocking: true, CommitOID: headCommitOID, Details: details, UpdatedAt: now}, retErr
	}
	blobFailCheck := func(err error) (sappr.SapPrCheck, error) {
		reason := "blob_read_failed"
		if sappr.IsCode(err, sappr.ErrCodeBlobNotFound) {
			reason = sappr.ErrCodeBlobNotFound
		}
		return failCheck(reason, err.Error(), nil, err)
	}
	if rcErr != nil {
		reason := "profile_scope_error"
		var de *sappr.DomainError
		if errors.As(rcErr, &de) && de != nil && strings.TrimSpace(de.Code) != "" {
			reason = de.Code
		}
		return failCheck(reason, rcErr.Error(), nil, rcErr)
	}
	if rc == nil || rc.Profile == nil {
		scopeErr := sappr.NewScopeMissingError(sappr.ErrCodeScopeMissing, "profile", "SAP-профиль не привязан или недоступен для проверки синтаксиса.", map[string]any{"prId": prID})
		return failCheck(sappr.ErrCodeScopeMissing, scopeErr.Error(), nil, scopeErr)
	}
	if len(steps) == 0 {
		return sappr.SapPrCheck{Kind: sappr.CheckKindSyntaxArch, Status: sappr.CheckStatusSuccess, Summary: "Нет шагов ABAP для проверки синтаксиса", CommitOID: headCommitOID, UpdatedAt: now}, nil
	}
	prSymbols, symErr := e.buildSamePRSymbolIndex(ctx, head, syncedSnap, steps)
	if symErr != nil {
		return blobFailCheck(symErr)
	}
	classPartsByName, resolvedPartsByName, cpErr := e.resolveSamePRClassParts(ctx, head, syncedSnap, steps)
	if cpErr != nil {
		return blobFailCheck(cpErr)
	}
	createdFunctions := map[string]bool{}
	for _, st := range steps {
		if op, a := parseMergeStepRaw(st); op == "sap_create_function_module" {
			if fn := strings.ToUpper(strings.TrimSpace(cmp.Or(strFromMap(a, "functionName"), st.ObjectName))); fn != "" {
				createdFunctions[fn] = true
			}
		}
	}
	type preparedSourceStep struct {
		stepIndex     int
		step          sappr.MergeStep
		normType, src string
		mergedParts   map[string][]string
		hasTarget     bool
	}
	samePRObjects, earliestSamePRStepIdx := collectSamePRModifiedObjects(steps)
	prepared := make([]preparedSourceStep, 0, len(steps))
	for stepIdx, st := range steps {
		normType, isSource := abap.NormalizeSourceType(st.ObjectType)
		if !isSource || st.ObjectName == "" {
			continue
		}
		src, parts, hasTarget, canBufferCheck, targetErr := e.extractStepCheckSource(ctx, head, syncedSnap, st)
		if targetErr != nil {
			return blobFailCheck(targetErr)
		}
		mergedParts := parts
		if normType == "CLASS" {
			clsKey := strings.ToUpper(st.ObjectName)
			mergedParts = mergeResolvedClassParts(parts, classPartsByName[clsKey], resolvedPartsByName[clsKey])
		}
		if canBufferCheck {
			prepared = append(prepared, preparedSourceStep{stepIndex: stepIdx, step: st, normType: normType, src: src, mergedParts: mergedParts, hasTarget: hasTarget})
		}
	}
	opCtx, deferredSymSet := rc.toOperationsContext(), map[string]struct{}{}
	for _, ps := range prepared {
		st := ps.step
		checkArgs, expectedMode := map[string]any{"type": ps.normType, "name": st.ObjectName}, "REPOSITORY"
		if ps.hasTarget {
			checkArgs["source"], expectedMode = ps.src, "BUFFER"
			if ps.normType == "CLASS" && len(ps.mergedParts) > 0 {
				checkArgs["classParts"] = ps.mergedParts
			}
		}
		var release func()
		if jc != nil {
			var acqErr error
			if release, acqErr = jc.AcquireRead(ctx, prProfileID); acqErr != nil {
				return failCheck("syntax_check_cancelled", acqErr.Error(), map[string]any{"objectKey": st.ObjectKey}, acqErr)
			}
		}
		resp, chkErr := e.callSAPMap(ctx, opCtx, "", "sap_check_source", checkArgs)
		if release != nil {
			release()
		}
		if chkErr != nil {
			if ps.normType == "FUNCTION" && createdFunctions[strings.ToUpper(st.ObjectName)] && isInspectNotFoundError(chkErr) {
				deferredSymSet[strings.ToUpper(st.ObjectName)] = struct{}{}
				continue
			}
			summary := fmt.Sprintf("Ошибка проверки синтаксиса %s в SAP (sap_check_source): %s", st.ObjectKey, formatReadableSapError(chkErr))
			d := map[string]any{"objectKey": st.ObjectKey, "error": chkErr.Error()}
			return failCheck("syntax_check_failed", summary, d, sappr.NewDomainError("ABAP_SYNTAX_ERROR", summary, d))
		}
		if !operations.IsSyntaxConfirmed(resp, expectedMode) {
			if strFromMap(resp, "checkedSource") == expectedMode {
				selfName := strings.ToUpper(strings.TrimSpace(st.ObjectName))
				var bufferObjs map[string]struct{}
				var refPrior []string
				if expectedMode == "BUFFER" {
					bufferObjs, refPrior = samePRObjects, findStepReferencedPriorPRObjects(ps.normType, selfName, ps.src, ps.mergedParts, ps.stepIndex, earliestSamePRStepIdx)
				}
				if allDeferred, matched := classifySyntaxErrorsWithSamePRDeps(resp, prSymbols, selfName, bufferObjs, refPrior); allDeferred {
					for _, sym := range matched {
						deferredSymSet[sym] = struct{}{}
					}
					continue
				}
			}
			summary := fmt.Sprintf("SAP не подтвердил синтаксис (%s)", expectedMode)
			if detail := diagnostics.FormatSyntaxErrors(resp, diagnostics.Credentials{}, 5); detail != "" {
				summary += ": " + detail
			}
			d := map[string]any{"objectKey": st.ObjectKey, "checkedMode": expectedMode}
			return failCheck("syntax_check_failed", summary, d, sappr.NewDomainError("ABAP_SYNTAX_ERROR", summary, d))
		}
	}
	summary := "Проверка синтаксиса пройдена"
	if len(deferredSymSet) > 0 {
		summary = fmt.Sprintf("Кросс-объектные ссылки на объекты из этого же PR (%s) будут проверены при публикации и активации", strings.Join(slices.Sorted(maps.Keys(deferredSymSet)), ", "))
	}
	return sappr.SapPrCheck{Kind: sappr.CheckKindSyntaxArch, Status: sappr.CheckStatusSuccess, Summary: summary, CommitOID: headCommitOID, UpdatedAt: now}, nil
}

var (
	reSamePRIdentToken         = regexp.MustCompile(`(?i)(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+`)
	reLocalSyntaxErrorPatterns = []*regexp.Regexp{
		regexp.MustCompile(`(?i)\b(?:unable\s+to\s+interpret|unknown\s+(?:statement|keyword|command)|invalid\s+statement|incomplete\s+statement|unexpected\s+(?:word|token|end|symbol)|last\s+statement\s+is\s+not\s+complete|end\s+of\s+statement\s+expected|comma\s+without\s+preceding\s+colon|syntax\s+error)\b`),
		regexp.MustCompile(`(?i)\bstatement\s+"[^"]+"\s+is\s+not\s+defined\b`),
		regexp.MustCompile(`(?i)(?:невозможно\s+интерпретировать|синтаксическ\p{L}*\s+ошибк\p{L}*|неизвестн\p{L}*\s+(?:оператор|ключев\p{L}*\s+слов\p{L}*|команд\p{L}*)|оператор\s+"[^"]+"\s+(?:неизвестн\p{L}*|не\s+определ\p{L}*)|недопустим\p{L}*\s+оператор|незаверш[её]нн\p{L}*\s+оператор|неожиданн\p{L}*\s+(?:слово|токен|конец|символ)|последний\s+оператор\s+не\s+заверш[её]н|запятая\s+без\s+предшествующ\p{L}*\s+двоеточи\p{L}*)`),
		regexp.MustCompile(`(?i)\b(?:missing\s+period|period\s+expected|terminated\s+by\s+a\s+period|unclosed\s+(?:literal|string|quote|comment|parenthes|bracket)|unterminated\s+(?:literal|string)|unmatched\s+(?:parenthes|bracket)|without\s+matching\s+(?:if|loop|do|while|case|method|class|form|function|try)|is\s+not\s+closed)\b`),
		regexp.MustCompile(`(?i)(?:\b(?:missing|expected)\s+['"]\.['"]|['"]\.['"]\s+expected\b)`),
		regexp.MustCompile(`(?i)\b(?:endif|endloop|enddo|endwhile|endcase|endmethod|endclass|endform|endfunction|endtry)\b.*(?:\bwithout\b|без)`),
		regexp.MustCompile(`(?i)(?:отсутствует\s+точка|заверш\p{L}*\s+оператор\s+точкой|ожидается\s+['"]\.['"]|точк\p{L}*\s+в\s+конце\s+оператора|незакрыт\p{L}*\s+(?:строков\p{L}*\s+литерал|литерал|кавычк\p{L}*|скобк\p{L}*|комментари\p{L}*|блок)|непарн\p{L}*\s+(?:скобк\p{L}*|кавычк\p{L}*)|без\s+соответствующ\p{L}*\s+(?:if|loop|do|while|case|method|class|form|function|try)|блок\s+[A-Za-z0-9_]+\s+не\s+закрыт)`),
	}
	reCrossObjectCompatPatterns = []*regexp.Regexp{
		regexp.MustCompile(`(?i)(?:формальн\p{L}*\s+параметр|не\s+имеет\s+(?:формальн\p{L}*\s+)?параметр\p{L}*|отсутствует\s+(?:формальн\p{L}*\s+|обязательн\p{L}*\s+|возвращаем\p{L}*\s+)?параметр|параметр\p{L}*\s+"[^"]+"\s+(?:не\s+существует|неизвест\p{L}*|не\s+определ\p{L}*|не\s+найден\p{L}*|несовместим\p{L}*)|обязательн\p{L}*\s+параметр|возвращаем\p{L}*\s+параметр|параметр\p{L}*\s+returning|функциональн\p{L}*\s+метод)`),
		regexp.MustCompile(`(?i)\b(?:formal\s+parameter|does\s+not\s+have\s+a\s+(?:formal\s+)?parameter|has\s+no\s+(?:formal\s+|returning\s+)?parameter|mandatory\s+parameter|returning\s+parameter|functional\s+method|parameter\s+"[^"]+"\s+(?:does\s+not\s+exist|is\s+unknown|is\s+not\s+defined|is\s+not\s+compatible|not\s+found)|no\s+value\s+was\s+passed\s+to\s+the\s+mandatory\s+parameter)\b`),
		regexp.MustCompile(`(?i)(?:несовместим\p{L}*\s+с\s+тип\p{L}*|не\s+совместим\p{L}*\s+с\s+тип\p{L}*|тип\p{L}*\s+параметр\p{L}*|конфликт\s+типов|не\s+может\s+быть\s+преобразован\p{L}*\s+к\s+типу|несовместим\p{L}*\s+типы?)`),
		regexp.MustCompile(`(?i)\b(?:not\s+type-compatible|type\s+conflict|not\s+compatible\s+with|incompatible\s+with|cannot\s+be\s+converted\s+to\s+the\s+type)\b`),
		regexp.MustCompile(`(?i)(?:неизвестн\p{L}*\s+(?:поле|тип|компонент|метод|интерфейс|класс|структур\p{L}*|таблиц\p{L}*|констант\p{L}*|атрибут|объект)|(?:поле|тип|компонент|метод|интерфейс|класс|структур\p{L}*|таблиц\p{L}*|элемент\s+данных|домен|констант\p{L}*|атрибут|событие|исключение|функциональн\p{L}*\s+модуль)\s+"[^"]+"\s+(?:не\s+существует|неизвест\p{L}*|является\s+неизвестн\p{L}*|не\s+найден\p{L}*|не\s+определ\p{L}*|не\s+объявлен\p{L}*|не\s+реализован\p{L}*|отсутствует)|не\s+(?:имеет|содержит)\s+(?:компонент\p{L}*|метод\p{L}*|пол\p{L}*|атрибут\p{L}*)|реализация\s+метода\s+"[^"]+"\s+отсутствует)`),
		regexp.MustCompile(`(?i)\b(?:unknown\s+(?:field|type|component|method|interface|class|structure|table|constant|attribute|object|data\s+object)|(?:the\s+)?(?:field|type|component|method|interface|class|class/interface|structure|table|data\s+element|domain|constant|attribute|event|exception|function\s+module)\s+"[^"]+"\s+(?:does\s+not\s+exist|is\s+unknown|is\s+not\s+defined|is\s+not\s+declared|is\s+not\s+implemented|not\s+found|is\s+missing)|does\s+not\s+have\s+a\s+(?:component|method|attribute)|has\s+no\s+(?:component|method|attribute)|implementation\s+missing\s+for\s+method)\b`),
	}
)

func collectSamePRCreatedClasses(steps []sappr.MergeStep) map[string]bool {
	out := map[string]bool{}
	for _, st := range steps {
		opName, args := parseMergeStepRaw(st)
		canonType := cmp.Or(publishorder.CanonicalType(st.ObjectType), publishorder.CanonicalType(strFromMap(args, "type")))
		clsName := strings.ToUpper(strings.TrimSpace(cmp.Or(st.ObjectName, strFromMap(args, "name"), strFromMap(args, "className"))))
		if clsName != "" && (opName == "sap_create_class" || ((opName == "" || opName == "sap_write_source" || opName == "sap_create_object") && canonType == "CLAS" && strings.EqualFold(st.ExpectedETag, "new"))) {
			out[clsName] = true
		}
	}
	return out
}

func isStructuredClassPartAbsentError(err error) bool {
	if err == nil {
		return false
	}
	if operations.SapObjectAbsent(err) {
		return true
	}
	f, ok := failure.As(err)
	return ok && f != nil && strings.EqualFold(strings.TrimSpace(f.Code), "HTTP_404") && intFromAny(f.Details["status"]) == 404 && boolFromMap(f.Details, "sapObjectAbsent")
}

func isSamePRMutatingObjectStep(opName string) bool {
	switch opName {
	case "", "sap_write_source", "sap_write_class_part", "sap_write_class_method", "sap_write_class_blocks",
		"sap_write_ddic", "sap_patch_structure", "sap_create_object", "sap_create_class",
		"sap_create_class_component", "sap_add_class_component", "sap_create_interface_component",
		"sap_create_function_module", "sap_create_function_group", "sap_move_method_visibility", "sap_change_method_visibility":
		return true
	}
	return false
}

func collectSamePRModifiedObjects(steps []sappr.MergeStep) (map[string]struct{}, map[string]int) {
	all, earliestIdx := make(map[string]struct{}, len(steps)), make(map[string]int, len(steps))
	for i, st := range steps {
		opName, args := parseMergeStepRaw(st)
		if !isSamePRMutatingObjectStep(opName) {
			continue
		}
		if objName := strings.ToUpper(strings.TrimSpace(cmp.Or(st.ObjectName, strFromMap(args, "name"), strFromMap(args, "functionName"), strFromMap(args, "objectName"), strFromMap(args, "className")))); objName != "" {
			all[objName] = struct{}{}
			if _, exists := earliestIdx[objName]; !exists {
				earliestIdx[objName] = i
			}
		}
	}
	return all, earliestIdx
}

func findStepReferencedPriorPRObjects(normType, selfName, src string, mergedParts map[string][]string, stepIndex int, earliest map[string]int) []string {
	if stepIndex <= 0 || len(earliest) == 0 || (strings.TrimSpace(src) == "" && len(mergedParts) == 0) {
		return nil
	}
	refs := publishorder.ExtractReferences(publishorder.Step{Args: map[string]any{"source": src}, ClassParts: mergedParts, Summary: &publishorder.StepSummary{Target: &publishorder.Target{Type: normType, Name: selfName}}})
	var matched []string
	for objName, idx := range earliest {
		if idx < stepIndex && objName != "" && objName != selfName {
			if _, ok := refs[objName]; ok {
				matched = append(matched, objName)
			}
		}
	}
	slices.Sort(matched)
	return matched
}

func matchesAnyRegex(msg string, patterns []*regexp.Regexp) bool {
	return slices.ContainsFunc(patterns, func(re *regexp.Regexp) bool { return re.MatchString(msg) })
}

func isCrossObjectCompatibilitySyntaxError(msg string) bool {
	return !matchesAnyRegex(msg, reLocalSyntaxErrorPatterns) && matchesAnyRegex(msg, reCrossObjectCompatPatterns)
}

func matchMentionedSamePRObject(msg, selfName string, samePRObjects map[string]struct{}) string {
	if len(samePRObjects) == 0 || !isCrossObjectCompatibilitySyntaxError(msg) {
		return ""
	}
	for _, rawTok := range reSamePRIdentToken.FindAllString(msg, -1) {
		if tok := strings.ToUpper(strings.TrimSpace(rawTok)); tok != "" && tok != selfName {
			if _, ok := samePRObjects[tok]; ok {
				return tok
			}
		}
	}
	return ""
}

func classifySyntaxErrorsWithSamePRDeps(resp map[string]any, prSymbols map[string]struct{}, selfName string, samePRObjects map[string]struct{}, referencedPrior []string) (bool, []string) {
	if resp == nil || (len(prSymbols) == 0 && len(samePRObjects) == 0 && len(referencedPrior) == 0) {
		return false, nil
	}
	rawItems := extractRawSyntaxErrorItems(resp)
	if len(rawItems) == 0 {
		return false, nil
	}
	matchedSet, blockingCount := map[string]struct{}{}, 0
	for _, item := range rawItems {
		msg, blocking := parseSyntaxErrorItem(item)
		if !blocking {
			continue
		}
		blockingCount++
		if msg == "" {
			return false, nil
		}
		if sym := matchUnknownSymbolInPR(msg, prSymbols); sym != "" {
			matchedSet[sym] = struct{}{}
		} else if obj := matchMentionedSamePRObject(msg, selfName, samePRObjects); obj != "" {
			matchedSet[obj] = struct{}{}
		} else if len(referencedPrior) > 0 && isCrossObjectCompatibilitySyntaxError(msg) {
			for _, dep := range referencedPrior {
				matchedSet[dep] = struct{}{}
			}
		} else {
			return false, nil
		}
	}
	if blockingCount == 0 || len(matchedSet) == 0 {
		return false, nil
	}
	return true, slices.Sorted(maps.Keys(matchedSet))
}

// --- MergeBackend transport, execution, readback & inspection ---

func (b *engineMergeBackend) CreateTransport(ctx context.Context, _ *jobs.JobContext, pr *sappr.SapPullRequest, description string) (string, error) {
	opCtx, err := b.loadWriteOpContext(ctx, pr, "sap_create_transport")
	if err != nil {
		return "", err
	}
	res, err := b.engine.callSAPMap(ctx, opCtx, "sap_create_transport", "sap_create_transport", map[string]any{"text": description})
	if err != nil {
		return "", err
	}
	hdr, _ := res["header"].(map[string]any)
	return cmp.Or(strFromMap(hdr, "trkorr"), strFromMap(res, "transport"), strFromMap(res, "trkorr")), nil
}

func (b *engineMergeBackend) FindRecentTransports(ctx context.Context, _ *jobs.JobContext, pr *sappr.SapPullRequest, since time.Time, description string) ([]string, error) {
	opCtx, err := b.loadOpContext(ctx, pr)
	if err != nil {
		return nil, err
	}
	raw, err := b.engine.callSAP(ctx, opCtx, "", "sap_list_transports", map[string]any{"status": "D"})
	if err != nil {
		return nil, err
	}
	var items []any
	switch v := raw.(type) {
	case []any:
		items = v
	case map[string]any:
		if list, ok := v["transports"].([]any); ok {
			items = list
		} else if list, ok := v["requests"].([]any); ok {
			items = list
		} else {
			return nil, errors.New("unexpected sap_list_transports response shape")
		}
	default:
		return nil, errors.New("unexpected sap_list_transports response shape")
	}
	wantDesc, seen := strings.TrimSpace(description), map[string]bool{}
	var matches []string
	for _, it := range items {
		m, _ := it.(map[string]any)
		if m == nil {
			continue
		}
		hdr, _ := m["header"].(map[string]any)
		if strFromMap(m, "strkorr") != "" || strFromMap(hdr, "strkorr") != "" {
			continue
		}
		if trType := strings.ToUpper(cmp.Or(strFromMap(m, "type"), strFromMap(m, "trfunction"), strFromMap(hdr, "trfunction"))); trType != "" && trType != "K" {
			continue
		}
		if strings.TrimSpace(cmp.Or(strFromMap(m, "description"), strFromMap(m, "as4text"), strFromMap(m, "text"), strFromMap(hdr, "as4text"), strFromMap(hdr, "text"))) != wantDesc {
			continue
		}
		if !since.IsZero() {
			if createdRaw := cmp.Or(strFromMap(m, "createdAt"), strFromMap(hdr, "createdAt")); createdRaw != "" {
				ts, pErr := time.Parse(time.RFC3339Nano, createdRaw)
				if pErr != nil {
					ts, pErr = time.Parse(time.RFC3339, createdRaw)
				}
				if pErr == nil && ts.Before(since) {
					continue
				}
			}
		}
		if tr := strings.ToUpper(strings.TrimSpace(cmp.Or(strFromMap(m, "trkorr"), strFromMap(m, "transport"), strFromMap(hdr, "trkorr")))); tr != "" && !seen[tr] {
			seen[tr], matches = true, append(matches, tr)
		}
	}
	slices.Sort(matches)
	return matches, nil
}

func (b *engineMergeBackend) ExecuteStep(ctx context.Context, _ *jobs.JobContext, pr *sappr.SapPullRequest, step sappr.MergeStep, transport, expectedETag string, _ bool) (*sappr.StepWriteResult, error) {
	ts := parseTypedStep(step)
	opName, args := cmp.Or(ts.opName, "sap_write_source"), ts.args
	opCtx, err := b.loadWriteOpContext(ctx, pr, opName)
	if err != nil {
		return nil, err
	}
	if _, ok := args["type"]; !ok && step.ObjectType != "" && sap.ToolAcceptsProperty(opName, "type") {
		if tadir, ok := abap.NormalizeTADIRType(step.ObjectType); opName == "sap_move_object_package" && ok {
			args["type"] = tadir
		} else {
			args["type"] = step.ObjectType
		}
	}
	if _, ok := args["name"]; !ok && step.ObjectName != "" && sap.ToolAcceptsProperty(opName, "name") {
		args["name"] = step.ObjectName
	}
	if transport != "" && ts.pkgName != "$TMP" && sap.ToolAcceptsProperty(opName, "transport") {
		args["transport"] = transport
	}
	if expectedETag != "" && sap.ToolAcceptsProperty(opName, "expectedEtag") {
		args["expectedEtag"] = expectedETag
	}
	missingSnapshotErr := func() error {
		msg := fmt.Sprintf("%s: final snapshot blob missing for %s", step.ObjectKey, step.Path)
		if pr.HeadCommit() == nil {
			msg = fmt.Sprintf("%s: PR has no head commit for blob %s", step.ObjectKey, step.Path)
		}
		return sappr.NewDomainError(sappr.ErrCodeMergeIncomplete, msg, map[string]any{"driftedObjects": []string{step.ObjectKey}})
	}

	if opName == "sap_write_source" {
		if ts.method != "" {
			args["method"] = ts.method
		}
		target, tErr := sappr.ResolveEffectiveTarget(ctx, sappr.EffectiveTargetRequest{PR: pr, Path: step.Path, Method: ts.method, InlineArgs: args, ReadBlob: b.engine.prBlobReader()})
		if tErr != nil {
			return nil, tErr
		}
		if target.Found {
			if ts.method != "" {
				aligned, aErr := b.engine.alignMethodPayloadForWrite(ctx, opCtx, pr, step, ts.method, target)
				if aErr != nil {
					return nil, aErr
				}
				args["source"] = aligned
			} else {
				args["source"] = target.Source
			}
		} else if step.Path != "" {
			return nil, missingSnapshotErr()
		}
		delete(args, "lines")
		delete(args, "skipPreWriteBufferCheck")
		if err := b.attachClassPartsForWriteSource(ctx, opCtx, pr, step, ts, args, expectedETag); err != nil {
			return nil, err
		}
	} else if opName == "sap_write_class_part" {
		target, tErr := sappr.ResolveEffectiveTarget(ctx, sappr.EffectiveTargetRequest{PR: pr, Path: step.Path, InlineArgs: args, ReadBlob: b.engine.prBlobReader()})
		if tErr != nil {
			return nil, tErr
		}
		delete(args, "lines")
		var resolvedPartLines []string
		if target.Found {
			if strings.IndexByte(target.Source, 0) >= 0 {
				return nil, sappr.NewDomainError(sappr.ErrCodeMergeIncomplete, fmt.Sprintf("%s: invalid NUL byte in target source for %s", step.ObjectKey, step.Path), map[string]any{"driftedObjects": []string{step.ObjectKey}})
			}
			if normLines := normalizeABAPSourceLines(target.Source); len(normLines) > 0 {
				resolvedPartLines = normLines
			} else if target.Origin == sappr.EffectiveTargetOriginInline && len(target.Lines) > 0 {
				resolvedPartLines = sanitizeABAPStringLines(target.Lines)
			} else {
				resolvedPartLines = []string{}
			}
			args["lines"] = resolvedPartLines
		} else if step.Path != "" {
			return nil, missingSnapshotErr()
		} else if existingLines, ok := toStringSliceAny(args["lines"]); ok {
			resolvedPartLines = existingLines
		}
		delete(args, "source")
		delete(args, "skipPreWriteBufferCheck")
		if ts.objName != "" && ts.part != "" && (len(resolvedPartLines) > 0 || step.Path != "") && hasSiblingWholeClassSourceStep(pr, ts.objName) {
			partMap, partReadErr := b.engine.readSAPClassPart(ctx, opCtx, ts.objName, ts.part)
			actualLines, _ := toStringSliceAny(partMap["lines"])
			if (partReadErr == nil && classPartMatchesLive(ts.objName, step.Path, resolvedPartLines, actualLines)) || (isInspectNotFoundError(partReadErr) && !classPartHasABAPCodeLine(resolvedPartLines)) {
				ctsEv, ctsCalls := b.engine.verifyClassPartOrWholeCTS(ctx, opCtx, pr, opName, step, transport, args, ts.objName)
				return &sappr.StepWriteResult{
					StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path, IsClassPart: true,
					ActualETag: extractResultETag(partMap), ReadbackLines: actualLines, NormalizedReadback: true, CTS: ctsEv, HTTPCalls: 1 + ctsCalls,
				}, nil
			}
		}
	}

	resMap, err := b.engine.callSAPMap(ctx, opCtx, opName, opName, args)
	if err != nil {
		return nil, err
	}
	needsReadback := opName == "sap_write_source" || (opName == "sap_write_class_part" && strFromMap(args, "part") != "")
	out := &sappr.StepWriteResult{
		StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path, Method: ts.method, IsClassPart: ts.isPart,
		ActualETag: extractResultETag(resMap), Task: extractResultTask(resMap, nil),
		NormalizedReadback: isNormalizedReadback(resMap) || !needsReadback, HTTPCalls: 2,
	}
	if lines, ok := toStringSliceAny(resMap["readbackLines"]); ok && len(lines) > 0 {
		out.ReadbackLines, out.NormalizedReadback = lines, true
	}
	if (opName == "sap_delete_object" || opName == "sap_delete_ddic") && boolFromMap(resMap, "deleted") {
		if confirmedPkg := strings.ToUpper(strings.TrimSpace(strFromMap(resMap, "packageName"))); confirmedPkg != "" {
			if canonKey := canonicalStepObjectKey(step, ts.objType, ts.objName); canonKey != "" {
				if rErr := b.engine.recordPreflightObjectPackage(ctx, pr, canonKey, confirmedPkg); rErr != nil && b.engine != nil && b.engine.logger != nil {
					b.engine.logger.WithNS("sidecar:sap-pr").Warn(ctx, "failed to persist confirmed pre-delete package", "prId", pr.ID, "objectKey", canonKey, "error", rErr.Error())
				}
			}
		}
	}
	var ctsEv *sappr.CTSEvidence
	var ctsCalls int
	if opName == "sap_write_source" {
		var ctsParts []string
		if boolFromMap(resMap, "atomicBlocks") {
			ctsParts, _ = toStringSliceAny(resMap["ctsParts"])
		} else if strFromMap(resMap, "status") == "CLASS_PARTS_WRITTEN" {
			ctsParts, _ = toStringSliceAny(resMap["writtenClassParts"])
		}
		if len(ctsParts) > 0 {
			occ, _ := resMap["occupancy"].(map[string]any)
			ctsEv, ctsCalls = b.engine.verifyStepCTSMembership(ctx, opCtx, pr, transport, stepCTSQuery{ObjectType: "CLASS", ObjectName: ts.objName, Parts: ctsParts}, occ)
			if ctsEv != nil && ctsEv.Outcome != sappr.CTSConfirmed && ctsEv.Reason == "transport_entry_part_mismatch" {
				wholeEv, wholeCalls := b.engine.verifyExecutedStepCTS(ctx, opCtx, pr, opName, step, transport, args, resMap)
				ctsCalls += wholeCalls
				if wholeEv != nil && wholeEv.Outcome == sappr.CTSConfirmed {
					ctsEv = wholeEv
				}
			}
		}
	}
	if ctsEv == nil {
		ctsEv, ctsCalls = b.engine.verifyExecutedStepCTS(ctx, opCtx, pr, opName, step, transport, args, resMap)
	}
	out.CTS, out.HTTPCalls = ctsEv, out.HTTPCalls+ctsCalls
	return out, nil
}

func (b *engineMergeBackend) attachClassPartsForWriteSource(ctx context.Context, opCtx *operations.WorkspaceContext, pr *sappr.SapPullRequest, step sappr.MergeStep, ts typedStepTarget, args map[string]any, expectedETag string) error {
	acceptsParts, acceptsSyntaxParts := sap.ToolAcceptsProperty("sap_write_source", "classParts"), sap.ToolAcceptsProperty("sap_write_source", "syntaxClassParts")
	if (!acceptsParts && !acceptsSyntaxParts) || sappr.CanonicalObjectType(cmp.Or(strFromMap(args, "type"), step.ObjectType)) != "CLASS" || ts.method != "" || strFromMap(args, "method") != "" || strFromMap(args, "section") != "" {
		delete(args, "classParts")
		delete(args, "syntaxClassParts")
		return nil
	}
	clsName := strings.ToUpper(strings.TrimSpace(step.ObjectName))
	if clsName == "" {
		return nil
	}
	existingParts, prSteps := normalizeClassPartsArg(args), sappr.ExtractMergeSteps(pr)
	siblingPartsByClass, _, cpErr := b.engine.resolveSamePRClassParts(ctx, pr.HeadCommit(), pr.SyncedTargetFiles, prSteps)
	if cpErr != nil {
		return cpErr
	}
	siblingParts, foldableSteps := siblingPartsByClass[clsName], collectFoldableSiblingClassPartSteps(clsName, prSteps)
	writeParts, syntaxOnlyParts := make(map[string][]string, len(existingParts)+len(siblingParts)), maps.Clone(siblingParts)
	if syntaxOnlyParts == nil {
		syntaxOnlyParts = map[string][]string{}
	}
	for k, v := range existingParts {
		if _, hasSiblingStep := foldableSteps[k]; !hasSiblingStep {
			writeParts[k] = v
			delete(syntaxOnlyParts, k)
		}
	}
	isNewClass := strings.EqualFold(strings.TrimSpace(expectedETag), "new")
	canFold := acceptsParts && len(foldableSteps) > 0
	if canFold {
		partStaleErr := func(partStep sappr.MergeStep, partName, expET, actET, msg string) error {
			return sappr.NewDomainFailure("STALE_SOURCE", "execute", failure.EffectNone, failure.RetryAfterUserAction, msg, map[string]any{
				"stale": true, "reason": sappr.CheckReasonStaleSource, "objectKey": partStep.ObjectKey, "objectType": partStep.ObjectType,
				"objectName": clsName, "part": partName, "path": partStep.Path, "expectedEtag": expET, "actualEtag": actET,
			})
		}
		for _, partName := range []string{"macros", "locals_def", "locals_imp", "testclasses"} {
			partStep, hasStep := foldableSteps[partName]
			if !hasStep {
				continue
			}
			partLines := siblingParts[partName]
			if len(partLines) == 0 {
				partLines = []string{"*"}
			}
			partExpectedETag := expectedETagForClassPartStep(pr, partStep)
			if !isNewClass || partExpectedETag != "" {
				partMap, partReadErr := b.engine.readSAPClassPart(ctx, opCtx, clsName, partName)
				if partReadErr != nil {
					if !isInspectNotFoundError(partReadErr) {
						return partReadErr
					}
					if partExpectedETag != "" {
						baseLines, hasBase := b.engine.extractStepBaseLines(ctx, pr, partStep)
						if !isStructuredClassPartAbsentError(partReadErr) || !((hasBase && !classPartHasABAPCodeLine(baseLines)) || (!hasBase && !classPartHasABAPCodeLine(partLines))) {
							return partStaleErr(partStep, partName, partExpectedETag, "", fmt.Sprintf("HTTP 412 ETag mismatch for %s (%s): expected %s, actual absent", partStep.ObjectKey, partName, partExpectedETag))
						}
					}
				} else {
					actualPartETag := extractResultETag(partMap)
					actualPartLines, _ := toStringSliceAny(partMap["lines"])
					alreadyApplied := linesMatchForReconcile("INCLUDE", clsName, partLines, actualPartLines)
					if partExpectedETag != "" {
						if !strings.EqualFold(actualPartETag, partExpectedETag) && !alreadyApplied && !(len(actualPartLines) == 0 && expectedETag != "" && strings.EqualFold(partExpectedETag, expectedETag)) {
							return partStaleErr(partStep, partName, partExpectedETag, actualPartETag, fmt.Sprintf("HTTP 412 ETag mismatch for %s (%s): expected %s, actual %s", partStep.ObjectKey, partName, partExpectedETag, actualPartETag))
						}
					} else if len(actualPartLines) > 0 && classPartHasABAPCodeLine(actualPartLines) && !alreadyApplied {
						return partStaleErr(partStep, partName, "", actualPartETag, fmt.Sprintf("HTTP 412 ETag mismatch for %s (%s): expected absent part, actual %s", partStep.ObjectKey, partName, actualPartETag))
					}
				}
			}
			writeParts[partName] = partLines
			delete(syntaxOnlyParts, partName)
		}
	}
	if len(writeParts) > 0 && acceptsParts {
		args["classParts"] = writeParts
	} else {
		delete(args, "classParts")
	}
	if len(syntaxOnlyParts) > 0 && acceptsSyntaxParts {
		args["syntaxClassParts"] = syntaxOnlyParts
	} else {
		delete(args, "syntaxClassParts")
	}
	return nil
}

func collectFoldableSiblingClassPartSteps(clsName string, prSteps []sappr.MergeStep) map[string]sappr.MergeStep {
	cls := strings.ToUpper(strings.TrimSpace(clsName))
	out := map[string]sappr.MergeStep{}
	for _, st := range prSteps {
		if ts := parseTypedStep(st); cls != "" && ts.opName == "sap_write_class_part" && ts.objName == cls {
			if _, ok := operations.ClassPartKeys[ts.part]; ok {
				out[ts.part] = st
			}
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func hasSiblingWholeClassSourceStep(pr *sappr.SapPullRequest, clsName string) bool {
	cls := strings.ToUpper(strings.TrimSpace(clsName))
	if pr == nil || cls == "" {
		return false
	}
	return slices.ContainsFunc(sappr.ExtractMergeSteps(pr), func(st sappr.MergeStep) bool {
		ts := parseTypedStep(st)
		return (ts.opName == "" || ts.opName == "sap_write_source") && (strings.EqualFold(ts.objType, "CLASS") || strings.EqualFold(ts.objType, "CLAS")) &&
			ts.objName == cls && ts.method == "" && strings.TrimSpace(strFromMap(ts.args, "method")) == "" && strings.TrimSpace(strFromMap(ts.args, "section")) == ""
	})
}

func expectedETagForClassPartStep(pr *sappr.SapPullRequest, st sappr.MergeStep) string {
	ts := parseTypedStep(st)
	if pr != nil && len(pr.StepBaseETags) > 0 {
		for _, k := range []string{ts.normPath, ts.partKey} {
			if k != "" {
				if synced := strings.TrimSpace(pr.StepBaseETags[k]); !isPlaceholderETag(synced) {
					return synced
				}
			}
		}
	}
	for _, cand := range []string{st.ExpectedETag, strFromMap(ts.args, "expectedEtag")} {
		if et := strings.TrimSpace(cand); !isPlaceholderETag(et) {
			return et
		}
	}
	return ""
}

func (e *Engine) granularClassMainCTSPartsForReconcile(ctx context.Context, pr *sappr.SapPullRequest, step sappr.MergeStep, wantLines []string) []string {
	if e == nil || pr == nil || len(wantLines) == 0 {
		return nil
	}
	baseLines, ok := e.extractStepBaseLines(ctx, pr, step)
	if !ok || len(baseLines) == 0 {
		return nil
	}
	decomposed, _, ok := abap.DecomposeClassMainChanges(baseLines, wantLines)
	if !ok {
		return nil
	}
	var parts []string
	for _, sec := range decomposed.SectionOrder {
		switch sec {
		case "public":
			parts = append(parts, "CLSD", "CPUB")
		case "protected":
			parts = append(parts, "CPRO")
		case "private":
			parts = append(parts, "CPRI")
		}
	}
	for _, meth := range decomposed.MethodOrder {
		parts = append(parts, "METH "+meth)
	}
	return parts
}

func classPartHasABAPCodeLine(lines []string) bool {
	return slices.ContainsFunc(lines, func(line string) bool {
		trimmed := strings.TrimSpace(line)
		return trimmed != "" && !strings.HasPrefix(line, "*") && !strings.HasPrefix(trimmed, `"`)
	})
}

func (b *engineMergeBackend) ReadPRBlob(ctx context.Context, sha string) ([]byte, error) {
	if b.engine == nil || b.engine.prMgr == nil {
		return nil, errors.New("PR manager not initialized")
	}
	return b.engine.prMgr.ReadBlob(ctx, sha)
}

func classPartMatchesLive(clsName, path string, wantLines, actualLines []string) bool {
	return (len(wantLines) > 0 && linesMatchForReconcile("INCLUDE", clsName, wantLines, actualLines)) ||
		(len(wantLines) == 0 && path != "" && len(actualLines) > 0 && linesMatchForReconcile("INCLUDE", clsName, []string{"*"}, actualLines))
}

func (b *engineMergeBackend) RefreshStepETag(ctx context.Context, _ *jobs.JobContext, pr *sappr.SapPullRequest, step sappr.MergeStep) (string, error) {
	opCtx, err := b.loadOpContext(ctx, pr)
	if err != nil {
		return "", err
	}
	ts := parseTypedStep(step)
	if ts.opName == "sap_write_class_part" && ts.objName != "" && ts.part != "" && hasSiblingWholeClassSourceStep(pr, ts.objName) {
		partMap, partErr := b.engine.readSAPClassPart(ctx, opCtx, ts.objName, ts.part)
		if partErr != nil {
			if isInspectNotFoundError(partErr) {
				return "", nil
			}
			return "", partErr
		}
		actualLines, _ := toStringSliceAny(partMap["lines"])
		if wantLines, hasWant, wantErr := extractExpectedSourceLinesForReconcile(ctx, b.engine.prMgr, pr, step, ts.args); wantErr == nil && hasWant && classPartMatchesLive(ts.objName, step.Path, wantLines, actualLines) {
			return "", nil
		}
		return extractResultETag(partMap), nil
	}
	et, _, err := b.engine.readStepCurrentETag(ctx, opCtx, step)
	if err != nil && !isInspectNotFoundError(err) {
		return "", err
	}
	return et, nil
}

func (b *engineMergeBackend) ReadbackStep(ctx context.Context, _ *jobs.JobContext, pr *sappr.SapPullRequest, step sappr.MergeStep) (*sappr.StepReadbackResult, error) {
	opCtx, err := b.loadOpContext(ctx, pr)
	if err != nil {
		return nil, err
	}
	ts, base := parseTypedStep(step), &sappr.StepReadbackResult{StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path}
	if ts.opName == "sap_write_class_part" {
		if ts.part == "" || ts.objName == "" {
			return base, nil
		}
		resMap, err := b.engine.readSAPClassPart(ctx, opCtx, ts.objName, ts.part)
		if err != nil {
			if isStructuredClassPartAbsentError(err) {
				if wantLines, hasWant, wantErr := extractExpectedSourceLinesForReconcile(ctx, b.engine.prMgr, pr, step, ts.args); wantErr == nil && hasWant && !classPartHasABAPCodeLine(wantLines) {
					base.HTTPCalls = 1
					return base, nil
				}
			}
			return nil, err
		}
		base.ActualETag, base.HTTPCalls = extractResultETag(resMap), 1
		base.ReadbackLines, _ = toStringSliceAny(resMap["lines"])
		return base, nil
	}
	if (ts.opName != "" && ts.opName != "sap_write_source") || !ts.isSource || strings.TrimSpace(step.ObjectName) == "" {
		return base, nil
	}
	readArgs := map[string]any{"type": ts.sourceType, "name": step.ObjectName}
	if ts.method != "" && ts.sourceType == "CLASS" {
		readArgs["method"] = ts.method
	}
	resMap, err := b.engine.callSAPMap(ctx, opCtx, "", "sap_read_source", readArgs)
	if err != nil {
		return nil, err
	}
	base.ActualETag, base.HTTPCalls = extractResultETag(resMap), 1
	base.ReadbackLines, _ = toStringSliceAny(resMap["lines"])
	return base, nil
}

func (b *engineMergeBackend) InspectStepInSAP(ctx context.Context, _ *jobs.JobContext, pr *sappr.SapPullRequest, step sappr.MergeStep, transport string) (*sappr.StepReconcileStatus, error) {
	ts := parseTypedStep(step)
	if unvReason, unverifiable := sappr.UnverifiableMutationReason(ts.opName); unverifiable {
		return &sappr.StepReconcileStatus{
			StepIndex: step.Index, Identity: sappr.IdentityOf(step), ObjectKey: step.ObjectKey, Path: step.Path,
			Outcome: sappr.ReconcileUnknown, State: sappr.ReconcileUnknown.LegacyState(),
			CTS: ctsEv(sappr.CTSUnknown, strings.TrimSpace(transport), "", "", unvReason), Reason: unvReason,
		}, nil
	}
	baseStatus := func(state, reason string, calls int) *sappr.StepReconcileStatus {
		return &sappr.StepReconcileStatus{StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path, State: state, Reason: reason, HTTPCalls: calls}
	}
	var cachedOpCtx *operations.WorkspaceContext
	getOpCtx := func() (*operations.WorkspaceContext, error) {
		if cachedOpCtx == nil {
			var err error
			if cachedOpCtx, err = b.loadOpContext(ctx, pr); err != nil {
				return nil, err
			}
		}
		return cachedOpCtx, nil
	}
	sapGet := func(tool string, args map[string]any) (map[string]any, bool, error) {
		opCtx, err := getOpCtx()
		if err != nil {
			return nil, false, err
		}
		resMap, err := b.engine.callSAPMap(ctx, opCtx, "", tool, args)
		if err != nil {
			if isInspectNotFoundError(err) {
				return nil, true, nil
			}
			return nil, false, err
		}
		return resMap, false, nil
	}
	remaining := func(calls int) (*sappr.StepReconcileStatus, error) { return baseStatus("remaining", "", calls), nil }
	sapGetOrRemain := func(tool string, args map[string]any) (map[string]any, *sappr.StepReconcileStatus, error) {
		resMap, notFound, err := sapGet(tool, args)
		if err != nil {
			return nil, nil, err
		}
		if notFound {
			st, _ := remaining(1)
			return nil, st, nil
		}
		return resMap, nil, nil
	}
	recordWithCTS := func(st *sappr.StepReconcileStatus, q stepCTSQuery, occ map[string]any) *sappr.StepReconcileStatus {
		st.State = "recorded"
		cts, calls := b.engine.verifyStepCTSMembership(ctx, cachedOpCtx, pr, transport, q, occ)
		attachStepCTSEvidence(st, cts, calls)
		return st
	}
	recordDeletedWithCTS := func(objType, objName string) *sappr.StepReconcileStatus {
		st := baseStatus("recorded", "", 1)
		cts, calls := b.engine.verifyDeletedStepCTSMembership(ctx, cachedOpCtx, pr, transport, canonicalStepObjectKey(step, objType, objName), stepCTSQuery{ObjectType: objType, ObjectName: objName}, "", nil)
		attachStepCTSEvidence(st, cts, calls)
		return st
	}

	switch ts.opName {
	case "sap_create_transport", "sap_update_transport_description":
		return remaining(0)

	case "sap_create_package":
		pkgName := cmp.Or(ts.pkgName, ts.objName)
		if pkgName == "" {
			return baseStatus("remaining", "package name is empty", 0), nil
		}
		resMap, rem, err := sapGetOrRemain("sap_read_package", map[string]any{"packageName": pkgName})
		if err != nil || rem != nil {
			return rem, err
		}
		if !boolFromMap(resMap, "exists") {
			return remaining(1)
		}
		st := baseStatus("recorded", "", 1)
		pkgMap, _ := resMap["package"].(map[string]any)
		sapPkg := strings.ToUpper(strings.TrimSpace(cmp.Or(strFromMap(resMap, "packageName"), strFromMap(pkgMap, "packageName"))))
		if sapPkg == "" && pkgName == "$TMP" {
			attachStepCTSEvidence(st, ctsEv(sappr.CTSUnknown, resolveExpectedTransportForCTS(pr, transport), "", "", "tmp_package_not_confirmed_by_sap"), 0)
			return st, nil
		}
		cts, calls := b.engine.verifyPackageCTSMembership(ctx, cachedOpCtx, pr, transport, cmp.Or(sapPkg, pkgName))
		attachStepCTSEvidence(st, cts, calls)
		return st, nil

	case "sap_create_function_group":
		fgName := strings.ToUpper(strings.TrimSpace(cmp.Or(strFromMap(ts.args, "functionGroup"), step.ObjectName)))
		if fgName == "" {
			return remaining(0)
		}
		resMap, rem, err := sapGetOrRemain("sap_read_function_group", map[string]any{"functionGroup": fgName})
		if err != nil || rem != nil {
			return rem, err
		}
		if boolFromMap(resMap, "exists") || strFromMap(resMap, "functionGroup") != "" {
			return recordWithCTS(baseStatus("recorded", "", 1), stepCTSQuery{ObjectType: "FUNCTION_GROUP", ObjectName: fgName}, nil), nil
		}
		return remaining(1)

	case "sap_write_ddic", "sap_patch_structure", "sap_delete_ddic":
		if !ts.isDDIC || ts.objName == "" {
			return remaining(0)
		}
		resMap, notFound, err := sapGet("sap_read_ddic", map[string]any{"type": ts.ddicType, "name": ts.objName})
		if err != nil {
			return nil, err
		}
		if notFound {
			if ts.opName == "sap_delete_ddic" {
				return recordDeletedWithCTS(ts.ddicType, ts.objName), nil
			}
			if ts.ddicType == "MSAG" && step.ExpectedETag != "" && !strings.EqualFold(step.ExpectedETag, "new") {
				return baseStatus("conflict", "MSAG object no longer exists in SAP", 1), nil
			}
			return remaining(1)
		}
		actualETag := extractResultETag(resMap)
		if ts.opName == "sap_delete_ddic" {
			if ts.ddicType == "MSAG" && step.ExpectedETag != "" && actualETag != "" && !strings.EqualFold(actualETag, step.ExpectedETag) {
				st := baseStatus("conflict", fmt.Sprintf("ETag changed externally before delete (%s != %s)", actualETag, step.ExpectedETag), 1)
				st.ActualETag = actualETag
				return st, nil
			}
			return remaining(1)
		}
		st, q := baseStatus("remaining", "", 1), stepCTSQuery{ObjectType: ts.ddicType, ObjectName: ts.objName}
		st.ActualETag = actualETag
		if strings.EqualFold(step.ExpectedETag, "new") {
			if ts.ddicType == "MSAG" {
				gotPkg, wantPkg := strings.ToUpper(strings.TrimSpace(strFromMap(resMap, "packageName"))), strings.ToUpper(strings.TrimSpace(strFromMap(ts.args, "packageName")))
				if gotPkg == "" || gotPkg == "$TMP" || (wantPkg != "" && gotPkg != wantPkg) {
					st.State, st.Reason = "conflict", fmt.Sprintf("existing MSAG package %q does not match target package %q", gotPkg, wantPkg)
					return st, nil
				}
				if !sap.MSAGTablesMatch(ts.objName, resMap["tables"], ts.args["tables"]) {
					st.State, st.Reason = "conflict", "existing MSAG definition does not match target"
					return st, nil
				}
			}
			return recordWithCTS(st, q, nil), nil
		}
		if step.ExpectedETag != "" && actualETag != "" && !strings.EqualFold(actualETag, step.ExpectedETag) {
			if ts.ddicType == "MSAG" && sap.MSAGTablesMatch(ts.objName, resMap["tables"], ts.args["tables"]) {
				return recordWithCTS(st, q, nil), nil
			}
			st.State, st.Reason = "conflict", fmt.Sprintf("ETag changed externally (%s != %s)", actualETag, step.ExpectedETag)
		}
		return st, nil

	case "sap_delete_object":
		if !ts.isSource || step.ObjectName == "" {
			return remaining(0)
		}
		if _, notFound, err := sapGet("sap_read_source", map[string]any{"type": ts.sourceType, "name": step.ObjectName}); err != nil {
			return nil, err
		} else if notFound {
			return recordDeletedWithCTS(ts.sourceType, step.ObjectName), nil
		}
		return remaining(1)

	case "sap_create_transport_task":
		tr := strings.ToUpper(strings.TrimSpace(strFromMap(ts.args, "transport")))
		if tr == "" || strings.HasPrefix(tr, "$") {
			tr = resolveExpectedTransportForCTS(pr, transport)
		}
		if tr == "" || operations.IsNewTransportSentinel(tr) {
			return remaining(0)
		}
		opCtx, err := getOpCtx()
		if err != nil {
			return nil, err
		}
		cts, calls := b.engine.verifyTransportTaskCTSMembership(ctx, opCtx, pr, tr)
		if cts != nil && (cts.Outcome == sappr.CTSConfirmed || cts.Outcome == sappr.CTSUnknown) {
			st := baseStatus("recorded", "", calls)
			if cts.Outcome == sappr.CTSUnknown {
				st.State, st.Reason = "unknown", cts.Reason
			}
			attachStepCTSEvidence(st, cts, 0)
			return st, nil
		}
		return remaining(calls)

	case "sap_create_function_module":
		fmName := strings.ToUpper(strings.TrimSpace(cmp.Or(strFromMap(ts.args, "functionName"), step.ObjectName)))
		if fmName == "" {
			return remaining(0)
		}
		resMap, rem, err := sapGetOrRemain("sap_read_source", map[string]any{"type": "FUNCTION", "name": fmName, "state": "LATEST"})
		if err != nil || rem != nil {
			return rem, err
		}
		st := baseStatus("recorded", "", 1)
		st.ActualETag = extractResultETag(resMap)
		return recordWithCTS(st, stepCTSQuery{ObjectType: "FUNCTION", ObjectName: fmName}, nil), nil

	case "sap_write_class_part":
		if ts.part == "" || ts.objName == "" {
			return remaining(0)
		}
		resMap, rem, err := sapGetOrRemain("sap_read_class_part", map[string]any{"name": ts.objName, "part": ts.part})
		if err != nil || rem != nil {
			return rem, err
		}
		actualLines, _ := toStringSliceAny(resMap["lines"])
		st := baseStatus("remaining", "", 1)
		st.ActualETag, st.ReadbackLines = extractResultETag(resMap), actualLines
		wantLines, hasWant, wantErr := extractExpectedSourceLinesForReconcile(ctx, b.engine.prMgr, pr, step, ts.args)
		if wantErr != nil {
			return nil, wantErr
		}
		if hasWant && linesMatchForReconcile("INCLUDE", ts.objName, wantLines, actualLines) {
			st.State = "recorded"
			cts, calls := b.engine.verifyClassPartOrWholeCTS(ctx, cachedOpCtx, pr, ts.opName, step, transport, ts.args, ts.objName)
			attachStepCTSEvidence(st, cts, calls)
		}
		return st, nil

	case "sap_create_class_component", "sap_create_interface_component", "sap_delete_class_component", "sap_move_method_visibility":
		if ts.objName == "" {
			return remaining(0)
		}
		objType := "CLASS"
		if ts.opName == "sap_create_interface_component" {
			objType = "INTERFACE"
		}
		resMap, rem, err := sapGetOrRemain("sap_outline", map[string]any{"type": objType, "name": ts.objName})
		if err != nil || rem != nil {
			return rem, err
		}
		st := baseStatus("remaining", "", 1)
		st.ActualETag = extractResultETag(resMap)
		if comp := strings.ToUpper(strings.TrimSpace(cmp.Or(strFromMap(ts.args, "component"), strFromMap(ts.args, "method")))); comp != "" {
			found := outlineContainsSymbol(resMap, comp)
			if (ts.opName == "sap_delete_class_component" && !found) ||
				((ts.opName == "sap_create_class_component" || ts.opName == "sap_create_interface_component") && found) ||
				(ts.opName == "sap_move_method_visibility" && outlineMethodHasVisibility(resMap, comp, strings.ToUpper(strings.TrimSpace(strFromMap(ts.args, "visibility"))))) {
				return recordWithCTS(st, buildStepCTSQuery(ts.opName, objType, ts.objName, ts.args), nil), nil
			}
		}
		return st, nil

	case "sap_move_object_package":
		if ts.pkgName == "" || ts.objType == "" || ts.objName == "" {
			return remaining(0)
		}
		opCtx, err := getOpCtx()
		if err != nil {
			return nil, err
		}
		if resMap, err := b.engine.readStepObjectStatus(ctx, opCtx, ts.objType, ts.objName); err == nil {
			if occ, ok := resMap["occupancy"].(map[string]any); ok && strings.EqualFold(strings.TrimSpace(strFromMap(occ, "packageName")), ts.pkgName) {
				return recordWithCTS(baseStatus("recorded", "", 1), stepCTSQuery{ObjectType: ts.objType, ObjectName: ts.objName}, occ), nil
			}
		}
		return remaining(1)
	}

	if !ts.isSource || strings.TrimSpace(step.ObjectName) == "" {
		return remaining(0)
	}
	readArgs := map[string]any{"type": ts.sourceType, "name": step.ObjectName}
	if ts.method != "" && ts.sourceType == "CLASS" {
		readArgs["method"] = ts.method
	}
	resMap, notFound, err := sapGet("sap_read_source", readArgs)
	if err != nil {
		return nil, err
	}
	if notFound {
		if ts.method != "" {
			return &sappr.StepReconcileStatus{
				StepIndex: step.Index, Identity: sappr.IdentityOf(step), ObjectKey: step.ObjectKey, Path: step.Path,
				Outcome: sappr.ReconcileUnknown, State: sappr.ReconcileUnknown.LegacyState(),
				CTS:    ctsEv(sappr.CTSUnknown, resolveExpectedTransportForCTS(pr, transport), "", "", "method_not_found_in_sap"),
				Reason: "method_not_found_in_sap", HTTPCalls: 1,
			}, nil
		}
		return remaining(1)
	}
	actualETag := extractResultETag(resMap)
	actualLines, _ := toStringSliceAny(resMap["lines"])
	st := &sappr.StepReconcileStatus{StepIndex: step.Index, Identity: sappr.IdentityOf(step), ObjectKey: step.ObjectKey, Path: step.Path, ActualETag: actualETag, ReadbackLines: actualLines, HTTPCalls: 1}
	wantLines, hasWant, wantErr := extractExpectedSourceLinesForReconcile(ctx, b.engine.prMgr, pr, step, ts.args)
	if wantErr != nil {
		return nil, wantErr
	}
	if ts.method != "" && ts.sourceType == "CLASS" {
		setOut := func(o sappr.ReconcileOutcome, reason string) *sappr.StepReconcileStatus {
			st.Outcome, st.State, st.Reason = o, o.LegacyState(), reason
			return st
		}
		if !hasWant {
			return setOut(sappr.ReconcileUnknown, "method_target_unavailable"), nil
		}
		ctsArgs := cloneMapNonNil(ts.args)
		ctsArgs["method"] = ts.method
		if methodBlocksMatch(actualLines, wantLines, ts.method) {
			setOut(sappr.ReconcileConfirmedApplied, "")
			cts, calls := b.engine.verifyStepCTSMembership(ctx, cachedOpCtx, pr, transport, buildStepCTSQuery(ts.opName, ts.sourceType, step.ObjectName, ctsArgs), nil)
			attachStepCTSEvidence(st, cts, calls)
			return st, nil
		}
		if baseBlock, hasBase := b.engine.extractStepBaseMethodBlock(ctx, pr, step, ts.method); hasBase && methodBlocksMatch(actualLines, baseBlock, ts.method) {
			if step.ExpectedETag != "" && actualETag != "" && !strings.EqualFold(actualETag, step.ExpectedETag) {
				return setOut(sappr.ReconcileConflict, fmt.Sprintf("ETag changed externally (%s != %s)", actualETag, step.ExpectedETag)), nil
			}
			return setOut(sappr.ReconcileConfirmedNotApplied, ""), nil
		}
		return setOut(sappr.ReconcileUnknown, fmt.Sprintf("method_source_mismatch:%s", ts.method)), nil
	}
	if hasWant {
		if linesMatchForReconcile(step.ObjectType, step.ObjectName, wantLines, actualLines) {
			var inlineParts map[string][]string
			if ts.sourceType == "CLASS" && ts.method == "" && strFromMap(ts.args, "section") == "" {
				inlineParts = normalizeClassPartsArg(ts.args)
			}
			allPartsMatch := true
			var partNames []string
			for _, pn := range []string{"macros", "locals_def", "locals_imp", "testclasses"} {
				wantPart, ok := inlineParts[pn]
				if !ok {
					continue
				}
				partNames = append(partNames, pn)
				partMap, partNotFound, partErr := sapGet("sap_read_class_part", map[string]any{"name": step.ObjectName, "part": pn})
				if partErr != nil {
					return nil, partErr
				}
				st.HTTPCalls++
				if partNotFound {
					if classPartHasABAPCodeLine(wantPart) {
						allPartsMatch = false
						break
					}
					continue
				}
				actualPartLines, _ := toStringSliceAny(partMap["lines"])
				if !linesMatchForReconcile("INCLUDE", step.ObjectName, wantPart, actualPartLines) {
					allPartsMatch = false
					break
				}
			}
			if allPartsMatch {
				st.State = "recorded"
				cts, calls := b.engine.verifyStepCTSMembership(ctx, cachedOpCtx, pr, transport, buildStepCTSQuery(ts.opName, ts.sourceType, step.ObjectName, ts.args), nil)
				if ts.sourceType == "CLASS" && ts.method == "" && cts != nil && cts.Outcome != sappr.CTSConfirmed && cts.Reason == "transport_entry_part_mismatch" {
					granParts := b.engine.granularClassMainCTSPartsForReconcile(ctx, pr, step, wantLines)
					if len(granParts) == 0 && len(partNames) > 0 {
						granParts = partNames
					}
					if len(granParts) > 0 {
						granEv, granCalls := b.engine.verifyStepCTSMembership(ctx, cachedOpCtx, pr, transport, stepCTSQuery{ObjectType: "CLASS", ObjectName: step.ObjectName, Parts: granParts}, nil)
						calls += granCalls
						if granEv != nil && granEv.Outcome == sappr.CTSConfirmed {
							cts = granEv
						}
					}
				}
				attachStepCTSEvidence(st, cts, calls)
				return st, nil
			}
		}
		if (ts.sourceType == "INTERFACE" && sap.IsEmptyInterfaceShell(step.ObjectName, actualLines) && !sap.IsEmptyInterfaceShell(step.ObjectName, wantLines)) ||
			(ts.sourceType == "CLASS" && sap.IsEmptyClassShell(step.ObjectName, actualLines) && !sap.IsEmptyClassShell(step.ObjectName, wantLines)) {
			st.State = "remaining"
			return st, nil
		}
	}
	if step.ExpectedETag != "" && actualETag != "" && actualETag != step.ExpectedETag {
		st.State, st.Reason = "conflict", fmt.Sprintf("ETag changed externally (%s != %s)", actualETag, step.ExpectedETag)
		return st, nil
	}
	st.State = "remaining"
	return st, nil
}

// --- CTS / E071 verification ---

type stepCTSQuery struct {
	ObjectType, ObjectName, Part string
	Parts                        []string
}

func ctsEv(outcome sappr.CTSOutcome, tr, task, pkg, reason string) *sappr.CTSEvidence {
	return &sappr.CTSEvidence{Outcome: outcome, Transport: tr, Task: task, Package: pkg, Reason: reason}
}

func buildStepCTSQuery(opName, objType, objName string, args map[string]any) stepCTSQuery {
	q := stepCTSQuery{ObjectType: objType, ObjectName: objName}
	if opName == "sap_write_class_part" {
		q.ObjectType, q.Part = "CLASS", strFromMap(args, "part")
	}
	if strings.EqualFold(strings.TrimSpace(opName), "sap_write_class_method") {
		if meth := strings.ToUpper(strings.TrimSpace(strFromMap(args, "method"))); meth != "" {
			q.ObjectType, q.Parts = "CLASS", []string{"METH " + meth}
		}
		return q
	}
	opArgs := cloneMapNonNil(args)
	if _, ok := opArgs["type"]; !ok && q.ObjectType != "" {
		opArgs["type"] = q.ObjectType
	}
	if _, ok := opArgs["name"]; !ok && q.ObjectName != "" {
		opArgs["name"] = q.ObjectName
	}
	if scope, parts, _ := operations.OperationCTSParts(cmp.Or(strings.TrimSpace(opName), "sap_write_source"), opArgs, nil); scope == "granular" && len(parts) > 0 {
		q.Parts = parts
	}
	return q
}

func resolveExpectedTransportForCTS(pr *sappr.SapPullRequest, transport string) string {
	cands := []string{transport}
	if pr != nil {
		cands = append(cands, pr.ResolvedTransport, pr.RequestedTransport)
	}
	for _, raw := range cands {
		if tr := strings.ToUpper(strings.TrimSpace(raw)); tr != "" && !strings.HasPrefix(tr, "$") {
			return tr
		}
	}
	return ""
}

func attachStepCTSEvidence(st *sappr.StepReconcileStatus, cts *sappr.CTSEvidence, calls int) {
	if st == nil {
		return
	}
	st.HTTPCalls += calls
	if cts == nil {
		st.CTS, st.InE071 = ctsEv(sappr.CTSUnknown, "", "", "", "cts_not_verified"), false
		return
	}
	norm := cts.Normalized()
	st.CTS, st.InE071 = &norm, norm.Outcome == sappr.CTSConfirmed
}

func ctsKeyMatchesAny(key string, prefixes ...string) bool {
	return slices.ContainsFunc(prefixes, func(p string) bool { return key == p || strings.HasPrefix(key, p+" ") })
}

var ctsObjectTypePrefixes = map[string][]string{
	"REPORT": {"REPS", "LIMU REPS", "PROG", "R3TR PROG"}, "INCLUDE": {"REPS", "LIMU REPS", "PROG", "R3TR PROG"}, "PROG": {"REPS", "LIMU REPS", "PROG", "R3TR PROG"},
	"FUNCTION": {"FUNC", "LIMU FUNC", "FUGR", "R3TR FUGR"}, "FUNC": {"FUNC", "LIMU FUNC", "FUGR", "R3TR FUGR"},
	"FUNCTION_GROUP": {"FUGR", "R3TR FUGR"}, "FUGR": {"FUGR", "R3TR FUGR"},
	"CLASS": {"CLAS", "R3TR CLAS"}, "CLAS": {"CLAS", "R3TR CLAS"},
	"INTERFACE": {"INTF", "R3TR INTF"}, "INTF": {"INTF", "R3TR INTF"},
	"STRUCTURE": {"TABL", "R3TR TABL", "STRU", "R3TR STRU"}, "STRU": {"TABL", "R3TR TABL", "STRU", "R3TR STRU"},
}

func ctsPartCoversQuery(q stepCTSQuery, part *string) bool {
	if part == nil {
		return true
	}
	key := strings.ToUpper(strings.Join(strings.Fields(*part), " "))
	if key == "" {
		return false
	}
	if q.Part != "" {
		if wantKey, ok := operations.ClassPartKeys[strings.ToLower(strings.TrimSpace(q.Part))]; ok {
			return key == wantKey
		}
		wantKey := strings.ToUpper(strings.Join(strings.Fields(q.Part), " "))
		if strings.HasPrefix(wantKey, "METH ") {
			return key == wantKey || key == "LIMU "+wantKey || ctsKeyMatchesAny(key, "CLAS", "R3TR CLAS")
		}
		return wantKey != "" && key == wantKey
	}
	objType := strings.ToUpper(strings.TrimSpace(q.ObjectType))
	if prefixes, ok := ctsObjectTypePrefixes[objType]; ok {
		return ctsKeyMatchesAny(key, prefixes...)
	}
	switch objType {
	case "TABL", "VIEW", "DOMA", "DTEL", "TTYP", "ENQU", "SHLP", "MSAG", "ENHO":
		return ctsKeyMatchesAny(key, objType, "R3TR "+objType)
	}
	return false
}

func evaluateCTSOccupancy(occ map[string]any, expectedTR, expectedUser string, q stepCTSQuery, eligibleTasks []string) (*sappr.CTSEvidence, bool) {
	wantTR := strings.ToUpper(strings.TrimSpace(expectedTR))
	if occ == nil {
		return ctsEv(sappr.CTSUnknown, wantTR, "", "", "cts_occupancy_missing"), false
	}
	occPkg := strings.ToUpper(strings.TrimSpace(strFromMap(occ, "packageName")))
	if !boolFromMap(occ, "supported") {
		return ctsEv(sappr.CTSUnknown, wantTR, "", occPkg, "cts_occupancy_unsupported"), false
	}
	if occPkg == "$TMP" {
		return ctsEv(sappr.CTSNotRequired, "", "", "$TMP", "local_tmp_package"), false
	}
	if wantTR == "" {
		return ctsEv(sappr.CTSUnknown, "", "", occPkg, "expected_transport_missing"), false
	}
	entries, err := operations.CTSRows(occ)
	if err != nil {
		return ctsEv(sappr.CTSUnknown, wantTR, "", occPkg, "cts_occupancy_invalid"), false
	}
	wantUser := strings.ToUpper(strings.TrimSpace(expectedUser))
	if len(q.Parts) > 0 {
		var needAnyTask bool
		var confirmedEv *sappr.CTSEvidence
		for _, reqPart := range q.Parts {
			ev, needTasks := evaluateSingleCTSOccupancy(entries, wantTR, wantUser, occPkg, stepCTSQuery{ObjectType: q.ObjectType, ObjectName: q.ObjectName, Part: reqPart}, eligibleTasks)
			if needTasks {
				needAnyTask = true
				continue
			}
			if ev == nil || ev.Outcome != sappr.CTSConfirmed {
				return ev, false
			}
			if confirmedEv == nil {
				confirmedEv = ev
			}
		}
		if needAnyTask {
			return nil, true
		}
		return confirmedEv, false
	}
	return evaluateSingleCTSOccupancy(entries, wantTR, wantUser, occPkg, q, eligibleTasks)
}

func evaluateSingleCTSOccupancy(entries []operations.CTSEntry, wantTR, wantUser, occPkg string, q stepCTSQuery, eligibleTasks []string) (*sappr.CTSEvidence, bool) {
	var hasCandidateTask, hasNonModifiable, hasWrongOwner, hasPartMismatch bool
	var ineligibleTask string
	var foreignTRs []string
	for _, ent := range entries {
		entTR := strings.ToUpper(strings.TrimSpace(ent.Trkorr))
		if !strings.EqualFold(entTR, wantTR) {
			if ent.Modifiable && entTR != "" && !slices.Contains(foreignTRs, entTR) {
				foreignTRs = append(foreignTRs, entTR)
			}
			continue
		}
		if !ent.Modifiable {
			hasNonModifiable = true
			continue
		}
		if wantUser != "" && !strings.EqualFold(strings.TrimSpace(ent.Owner), wantUser) {
			hasWrongOwner = true
			continue
		}
		if !ctsPartCoversQuery(q, ent.Part) {
			hasPartMismatch = true
			continue
		}
		rowTask := ""
		if ent.Task != nil {
			rowTask = strings.ToUpper(strings.TrimSpace(*ent.Task))
		}
		if rowTask == "" {
			return ctsEv(sappr.CTSConfirmed, wantTR, "", occPkg, "e071_header_entry_confirmed"), false
		}
		if eligibleTasks == nil {
			hasCandidateTask = true
			continue
		}
		if slices.Contains(eligibleTasks, rowTask) {
			return ctsEv(sappr.CTSConfirmed, wantTR, rowTask, occPkg, "e071_membership_confirmed"), false
		}
		ineligibleTask = rowTask
	}
	if hasCandidateTask {
		return nil, true
	}
	switch {
	case ineligibleTask != "":
		return ctsEv(sappr.CTSMissing, wantTR, ineligibleTask, occPkg, "task_not_eligible_in_transport"), false
	case len(foreignTRs) > 0:
		slices.Sort(foreignTRs)
		return ctsEv(sappr.CTSMissing, wantTR, "", occPkg, "foreign_transport:"+strings.Join(foreignTRs, ",")), false
	case hasNonModifiable:
		return ctsEv(sappr.CTSMissing, wantTR, "", occPkg, "transport_entry_not_modifiable"), false
	case hasWrongOwner:
		return ctsEv(sappr.CTSMissing, wantTR, "", occPkg, "transport_entry_wrong_owner"), false
	case hasPartMismatch:
		return ctsEv(sappr.CTSMissing, wantTR, "", occPkg, "transport_entry_part_mismatch"), false
	default:
		return ctsEv(sappr.CTSMissing, wantTR, "", occPkg, "missing_in_e071"), false
	}
}

func (e *Engine) fetchCTSOccupancy(ctx context.Context, opCtx *operations.WorkspaceContext, expectedTR string, q stepCTSQuery, prefetched map[string]any) (map[string]any, *sappr.CTSEvidence, int) {
	if prefetched != nil {
		return prefetched, nil, 0
	}
	if opCtx == nil {
		return nil, ctsEv(sappr.CTSUnknown, expectedTR, "", "", "sap_context_missing"), 0
	}
	statusMap, sErr := e.callSAPMap(ctx, opCtx, "", "sap_object_status", map[string]any{"type": q.ObjectType, "name": q.ObjectName})
	if sErr != nil {
		return nil, ctsEv(sappr.CTSUnknown, expectedTR, "", "", "cts_occupancy_unavailable"), 1
	}
	occ, _ := statusMap["occupancy"].(map[string]any)
	return occ, nil, 1
}

func (e *Engine) fetchEligibleWorkbenchTasks(ctx context.Context, opCtx *operations.WorkspaceContext, expectedTR, occPkg string) ([]string, *sappr.CTSEvidence, int) {
	if opCtx == nil {
		return nil, ctsEv(sappr.CTSUnknown, expectedTR, "", occPkg, "sap_context_missing"), 0
	}
	resMap, err := e.callSAPMap(ctx, opCtx, "", "sap_workbench_tasks", map[string]any{"transport": expectedTR})
	if err != nil {
		return nil, ctsEv(sappr.CTSUnknown, expectedTR, "", occPkg, "cts_tasks_lookup_failed"), 1
	}
	rawTasks, ok := toStringSliceAny(resMap["tasks"])
	if !ok {
		return nil, ctsEv(sappr.CTSUnknown, expectedTR, "", occPkg, "cts_tasks_invalid_response"), 1
	}
	eligible := make([]string, 0, len(rawTasks))
	for _, tk := range rawTasks {
		if norm := strings.ToUpper(strings.TrimSpace(tk)); norm != "" {
			eligible = append(eligible, norm)
		}
	}
	return eligible, nil, 1
}

func (e *Engine) verifyStepCTSMembership(ctx context.Context, opCtx *operations.WorkspaceContext, pr *sappr.SapPullRequest, transport string, q stepCTSQuery, prefetchedOcc map[string]any) (*sappr.CTSEvidence, int) {
	expectedTR, expectedUser := resolveExpectedTransportForCTS(pr, transport), ""
	if opCtx != nil && opCtx.Profile != nil {
		expectedUser = strings.TrimSpace(opCtx.Profile.Credentials.User)
		if expectedUser == "" && opCtx.Profile.UserFile != "" {
			u, uErr := readCredentialFile(opCtx.Profile.UserFile)
			if uErr != nil || strings.TrimSpace(u) == "" {
				return ctsEv(sappr.CTSUnknown, expectedTR, "", "", "sap_user_unavailable"), 0
			}
			expectedUser = strings.TrimSpace(u)
		}
	}
	occ, errEv, calls := e.fetchCTSOccupancy(ctx, opCtx, expectedTR, q, prefetchedOcc)
	if errEv != nil {
		return errEv, calls
	}
	ev, needTasks := evaluateCTSOccupancy(occ, expectedTR, expectedUser, q, nil)
	if !needTasks {
		return ev, calls
	}
	eligible, taskErrEv, tCalls := e.fetchEligibleWorkbenchTasks(ctx, opCtx, expectedTR, strings.ToUpper(strings.TrimSpace(strFromMap(occ, "packageName"))))
	calls += tCalls
	if taskErrEv != nil {
		return taskErrEv, calls
	}
	ev, _ = evaluateCTSOccupancy(occ, expectedTR, expectedUser, q, eligible)
	return ev, calls
}

func (e *Engine) verifyClassPartOrWholeCTS(ctx context.Context, opCtx *operations.WorkspaceContext, pr *sappr.SapPullRequest, opName string, step sappr.MergeStep, transport string, args map[string]any, clsName string) (*sappr.CTSEvidence, int) {
	cts, calls := e.verifyExecutedStepCTS(ctx, opCtx, pr, opName, step, transport, args, nil)
	if cts != nil && cts.Outcome != sappr.CTSConfirmed && cts.Reason == "transport_entry_part_mismatch" {
		wholeEv, wholeCalls := e.verifyStepCTSMembership(ctx, opCtx, pr, transport, stepCTSQuery{ObjectType: "CLASS", ObjectName: clsName}, nil)
		calls += wholeCalls
		if wholeEv != nil && wholeEv.Outcome == sappr.CTSConfirmed {
			cts = wholeEv
		}
	}
	return cts, calls
}

const sapPrPreflightPackagesKeyPrefix = "sap-pr-preflight-packages:"

type prPreflightPackagesRecord struct {
	CommitOID string            `json:"commitOid,omitempty"`
	Packages  map[string]string `json:"packages,omitempty"`
}

func extractConfirmedOccupancyPackage(statusOrOcc map[string]any) string {
	if statusOrOcc == nil {
		return ""
	}
	occ := statusOrOcc
	if nested, ok := statusOrOcc["occupancy"].(map[string]any); ok && nested != nil {
		occ = nested
	}
	if !boolFromMap(occ, "supported") {
		return ""
	}
	return strings.ToUpper(strings.TrimSpace(strFromMap(occ, "packageName")))
}

func normalizeCanonicalObjectKey(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if t, n, ok := strings.Cut(trimmed, ":"); ok && t != "" && n != "" {
		if canon := sappr.CanonicalObjectKey(t, n); canon != "" {
			return canon
		}
	}
	return strings.ToUpper(trimmed)
}

func canonicalStepObjectKey(step sappr.MergeStep, objType, objName string) string {
	return cmp.Or(sappr.CanonicalObjectKey(objType, objName), sappr.CanonicalObjectKey(step.ObjectType, step.ObjectName), normalizeCanonicalObjectKey(step.ObjectKey))
}

func (e *Engine) recordPreflightObjectPackage(ctx context.Context, pr *sappr.SapPullRequest, objKey, pkg string) error {
	canonKey, normPkg := normalizeCanonicalObjectKey(objKey), strings.ToUpper(strings.TrimSpace(pkg))
	if e == nil || e.kv == nil || pr == nil || strings.TrimSpace(pr.ID) == "" || canonKey == "" || normPkg == "" {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	kvKey, headOID := sapPrPreflightPackagesKeyPrefix+strings.TrimSpace(pr.ID), strings.TrimSpace(pr.HeadCommitOID)
	e.checkpointMu.Lock()
	defer e.checkpointMu.Unlock()
	return store.RunInTx(ctx, e.kv, func(tx store.KVTx) error {
		rec, _, err := loadKVJSONInTx[prPreflightPackagesRecord](tx, kvKey, "corrupted_preflight_packages")
		if err != nil {
			return fmt.Errorf("decode preflight packages for PR %s: %w", pr.ID, err)
		}
		if rec.CommitOID != "" && headOID != "" && rec.CommitOID != headOID {
			rec.Packages = nil
		}
		if rec.Packages == nil {
			rec.Packages = map[string]string{}
		}
		rec.CommitOID, rec.Packages[canonKey] = headOID, normPkg
		return saveKVJSONInTx(tx, kvKey, rec)
	})
}

func (e *Engine) lookupConfirmedPreDeletePackage(ctx context.Context, pr *sappr.SapPullRequest, objKey string) string {
	canonKey := normalizeCanonicalObjectKey(objKey)
	if canonKey == "" || pr == nil {
		return ""
	}
	ctx, headOID := cmp.Or(ctx, context.Background()), strings.TrimSpace(pr.HeadCommitOID)
	if e != nil && e.kv != nil && strings.TrimSpace(pr.ID) != "" {
		var rec prPreflightPackagesRecord
		var found bool
		if err := store.RunInTx(ctx, e.kv, func(tx store.KVTx) error {
			var gErr error
			rec, found, gErr = loadKVJSONInTx[prPreflightPackagesRecord](tx, sapPrPreflightPackagesKeyPrefix+strings.TrimSpace(pr.ID), "corrupted_preflight_packages")
			return gErr
		}); err != nil {
			if e.logger != nil {
				e.logger.WithNS("sidecar:sap-pr").Warn(ctx, "failed to load preflight packages", "prId", pr.ID, "objectKey", canonKey, "error", err.Error())
			}
			return ""
		} else if found && (rec.CommitOID == "" || headOID == "" || rec.CommitOID == headOID) {
			if pkg := strings.ToUpper(strings.TrimSpace(rec.Packages[canonKey])); pkg != "" {
				return pkg
			}
		}
	}
	for i := len(pr.Checks) - 1; i >= 0; i-- {
		chk := pr.Checks[i]
		if chk.Kind != sappr.CheckKindPreflightEtag || len(chk.Details) == 0 || (chk.CommitOID != "" && headOID != "" && chk.CommitOID != headOID) {
			continue
		}
		if rawPkgs, ok := chk.Details["objectPackages"].(map[string]string); ok {
			for k, v := range rawPkgs {
				if normalizeCanonicalObjectKey(k) == canonKey && strings.TrimSpace(v) != "" {
					return strings.ToUpper(strings.TrimSpace(v))
				}
			}
		} else if rawPkgs, ok := chk.Details["objectPackages"].(map[string]any); ok {
			for k, v := range rawPkgs {
				if s, ok := v.(string); ok && normalizeCanonicalObjectKey(k) == canonKey && strings.TrimSpace(s) != "" {
					return strings.ToUpper(strings.TrimSpace(s))
				}
			}
		}
	}
	return ""
}

func (e *Engine) verifyDeletedStepCTSMembership(ctx context.Context, opCtx *operations.WorkspaceContext, pr *sappr.SapPullRequest, transport, objKey string, q stepCTSQuery, sapConfirmedPreDeletePkg string, prefetchedOcc map[string]any) (*sappr.CTSEvidence, int) {
	occ, errEv, calls := e.fetchCTSOccupancy(ctx, opCtx, resolveExpectedTransportForCTS(pr, transport), q, prefetchedOcc)
	if errEv != nil {
		return errEv, calls
	}
	if boolFromMap(occ, "supported") {
		if entries, rowsErr := operations.CTSRows(occ); rowsErr == nil && len(entries) == 0 && strings.TrimSpace(strFromMap(occ, "packageName")) == "" {
			if strings.ToUpper(strings.TrimSpace(cmp.Or(sapConfirmedPreDeletePkg, e.lookupConfirmedPreDeletePackage(ctx, pr, objKey)))) == "$TMP" {
				return ctsEv(sappr.CTSNotRequired, "", "", "$TMP", "local_tmp_package"), calls
			}
		}
	}
	ev, extraCalls := e.verifyStepCTSMembership(ctx, opCtx, pr, transport, q, occ)
	return ev, calls + extraCalls
}

func (e *Engine) verifyPackageCTSMembership(ctx context.Context, opCtx *operations.WorkspaceContext, pr *sappr.SapPullRequest, transport, pkgName string) (*sappr.CTSEvidence, int) {
	pkg := strings.ToUpper(strings.TrimSpace(pkgName))
	if pkg == "$TMP" {
		return ctsEv(sappr.CTSNotRequired, "", "", "$TMP", "local_tmp_package"), 0
	}
	expectedTR := resolveExpectedTransportForCTS(pr, transport)
	if expectedTR == "" {
		return ctsEv(sappr.CTSUnknown, "", "", pkg, "expected_transport_missing"), 0
	}
	if opCtx == nil {
		return ctsEv(sappr.CTSUnknown, expectedTR, "", pkg, "sap_context_missing"), 0
	}
	resMap, err := e.callSAPMap(ctx, opCtx, "", "sap_get_transport", map[string]any{"transport": expectedTR})
	if err != nil {
		return ctsEv(sappr.CTSUnknown, expectedTR, "", pkg, "package_cts_lookup_failed"), 1
	}
	if resMap == nil {
		return ctsEv(sappr.CTSUnknown, expectedTR, "", pkg, "package_cts_invalid_response"), 1
	}
	if hdr, ok := resMap["header"].(map[string]any); ok {
		if status := strings.ToUpper(strings.TrimSpace(cmp.Or(strFromMap(hdr, "status"), strFromMap(hdr, "trstatus")))); status != "" && status != "D" {
			return ctsEv(sappr.CTSMissing, expectedTR, "", pkg, "transport_not_modifiable"), 1
		}
	}
	objs, ok := resMap["objects"].([]any)
	if !ok {
		return ctsEv(sappr.CTSUnknown, expectedTR, "", pkg, "package_cts_invalid_response"), 1
	}
	for _, it := range objs {
		if m, _ := it.(map[string]any); m != nil {
			typ, name := strings.ToUpper(strings.TrimSpace(strFromMap(m, "type"))), strings.ToUpper(strings.TrimSpace(strFromMap(m, "name")))
			if (typ == "DEVC" || typ == "PACKAGE") && name == pkg {
				return ctsEv(sappr.CTSConfirmed, expectedTR, "", pkg, "transport_objects_verified"), 1
			}
		}
	}
	return ctsEv(sappr.CTSMissing, expectedTR, "", pkg, "missing_in_transport_objects"), 1
}

func (e *Engine) verifyTransportTaskCTSMembership(ctx context.Context, opCtx *operations.WorkspaceContext, pr *sappr.SapPullRequest, transport string) (*sappr.CTSEvidence, int) {
	expectedTR := resolveExpectedTransportForCTS(pr, transport)
	if expectedTR == "" {
		return ctsEv(sappr.CTSUnknown, "", "", "", "expected_transport_missing"), 0
	}
	eligible, errEv, calls := e.fetchEligibleWorkbenchTasks(ctx, opCtx, expectedTR, "")
	if errEv != nil {
		return errEv, calls
	}
	if len(eligible) > 0 {
		return ctsEv(sappr.CTSConfirmed, expectedTR, eligible[0], "", "transport_task_verified"), calls
	}
	return ctsEv(sappr.CTSMissing, expectedTR, "", "", "no_eligible_task_in_transport"), calls
}

func buildStepCTSQueryForOp(opName string, step sappr.MergeStep, args map[string]any) stepCTSQuery {
	objType, objName := cmp.Or(step.ObjectType, strFromMap(args, "type")), cmp.Or(step.ObjectName, strFromMap(args, "name"))
	switch opName {
	case "sap_create_function_group":
		objType, objName = "FUNCTION_GROUP", cmp.Or(strFromMap(args, "functionGroup"), objName)
	case "sap_create_function_module":
		objType, objName = "FUNCTION", cmp.Or(strFromMap(args, "functionName"), objName)
	case "sap_write_class_part":
		objType = "CLASS"
	}
	ctsArgs := args
	if method := sappr.StepMethod(step); method != "" && strFromMap(args, "method") == "" {
		ctsArgs = cloneMapNonNil(args)
		ctsArgs["method"] = method
	}
	return buildStepCTSQuery(opName, objType, objName, ctsArgs)
}

func (e *Engine) verifyExecutedStepCTS(ctx context.Context, opCtx *operations.WorkspaceContext, pr *sappr.SapPullRequest, opName string, step sappr.MergeStep, transport string, args, resMap map[string]any) (*sappr.CTSEvidence, int) {
	if opName == "sap_delete_object" || opName == "sap_delete_ddic" {
		q := buildStepCTSQuery(opName, cmp.Or(step.ObjectType, strFromMap(args, "type")), cmp.Or(step.ObjectName, strFromMap(args, "name")), args)
		if q.ObjectType == "" || q.ObjectName == "" {
			return ctsEv(sappr.CTSUnknown, resolveExpectedTransportForCTS(pr, transport), "", "", "cts_target_unresolved"), 0
		}
		occ, _ := resMap["occupancy"].(map[string]any)
		sapConfirmedPkg := ""
		if boolFromMap(resMap, "deleted") {
			sapConfirmedPkg = strings.ToUpper(strings.TrimSpace(strFromMap(resMap, "packageName")))
		}
		return e.verifyDeletedStepCTSMembership(ctx, opCtx, pr, transport, canonicalStepObjectKey(step, q.ObjectType, q.ObjectName), q, sapConfirmedPkg, occ)
	}
	if occ, ok := resMap["occupancy"].(map[string]any); ok && occ != nil {
		return e.verifyStepCTSMembership(ctx, opCtx, pr, transport, buildStepCTSQueryForOp(opName, step, args), occ)
	}
	switch opName {
	case "sap_create_package":
		pkgMap, _ := resMap["package"].(map[string]any)
		pkgName := cmp.Or(strFromMap(pkgMap, "packageName"), strFromMap(resMap, "packageName"))
		if pkgName == "" {
			argPkg := strings.ToUpper(strings.TrimSpace(cmp.Or(strFromMap(args, "packageName"), strFromMap(args, "package"), step.ObjectName)))
			if argPkg == "$TMP" {
				return ctsEv(sappr.CTSUnknown, resolveExpectedTransportForCTS(pr, transport), "", "", "tmp_package_not_confirmed_by_sap"), 0
			}
			pkgName = argPkg
		}
		return e.verifyPackageCTSMembership(ctx, opCtx, pr, transport, pkgName)
	case "sap_create_transport_task":
		tr := strings.ToUpper(strings.TrimSpace(cmp.Or(strFromMap(resMap, "transport"), resolveExpectedTransportForCTS(pr, transport))))
		task := strings.ToUpper(strings.TrimSpace(strFromMap(resMap, "task")))
		if tasks, ok := toStringSliceAny(resMap["tasks"]); ok && tr != "" && task != "" && slices.ContainsFunc(tasks, func(tk string) bool { return strings.EqualFold(strings.TrimSpace(tk), task) }) {
			return ctsEv(sappr.CTSConfirmed, tr, task, "", "transport_task_verified"), 0
		}
		return e.verifyTransportTaskCTSMembership(ctx, opCtx, pr, tr)
	case "sap_create_transport", "sap_update_transport_description":
		hdr, _ := resMap["header"].(map[string]any)
		if tr := strings.ToUpper(strings.TrimSpace(cmp.Or(strFromMap(hdr, "trkorr"), strFromMap(resMap, "transport"), strFromMap(resMap, "trkorr")))); tr != "" {
			return ctsEv(sappr.CTSConfirmed, tr, "", "", "transport_header_verified"), 0
		}
		return ctsEv(sappr.CTSUnknown, "", "", "", "transport_header_unverified"), 0
	case "sap_delete_editor_buffer":
		return ctsEv(sappr.CTSNotRequired, "", "", "", "editor_buffer_not_e071"), 0
	default:
		q := buildStepCTSQueryForOp(opName, step, args)
		if q.ObjectType == "" || q.ObjectName == "" {
			return ctsEv(sappr.CTSUnknown, resolveExpectedTransportForCTS(pr, transport), "", "", "cts_target_unresolved"), 0
		}
		return e.verifyStepCTSMembership(ctx, opCtx, pr, transport, q, nil)
	}
}

// --- Outline, reconcile, checkpoints, audit & commit helpers ---

func outlineMethodHasVisibility(outline map[string]any, methodName, wantVis string) bool {
	if outline == nil || methodName == "" || wantVis == "" {
		return false
	}
	normVis := func(v string) string {
		s := strings.ToUpper(strings.TrimSpace(v))
		return cmp.Or(map[string]string{"0": "PRIVATE", "1": "PROTECTED", "2": "PUBLIC"}[s], s)
	}
	want := normVis(wantVis)
	for _, key := range []string{"methods", "components"} {
		for _, m := range extractMapRowsOrEmpty(outline[key]) {
			if strings.EqualFold(strings.TrimSpace(cmp.Or(strFromMap(m, "name"), strFromMap(m, "method"))), methodName) &&
				normVis(cmp.Or(strFromMap(m, "exposure"), strFromMap(m, "visibility"))) == want {
				return true
			}
		}
	}
	return false
}

func outlineContainsSymbol(outline map[string]any, upperName string) bool {
	if outline == nil || upperName == "" {
		return false
	}
	for _, key := range []string{"methods", "attributes", "events", "types", "constants", "components", "symbols"} {
		items, _ := outline[key].([]any)
		for _, it := range items {
			switch v := it.(type) {
			case string:
				if strings.EqualFold(strings.TrimSpace(v), upperName) {
					return true
				}
			case map[string]any:
				if strings.EqualFold(strings.TrimSpace(cmp.Or(strFromMap(v, "name"), strFromMap(v, "component"), strFromMap(v, "method"))), upperName) {
					return true
				}
			}
		}
	}
	return false
}

func linesMatchForReconcile(objType, objName string, want, actual []string) bool {
	if len(want) == 0 && len(actual) == 0 {
		return true
	}
	if sappr.CanonicalObjectType(objType) == "CLASS" {
		return abap.ClassReadbackEquivalent(objName, want, actual)
	}
	if len(want) != len(actual) {
		return false
	}
	for i := range want {
		if strings.TrimRight(want[i], " \t\r") != strings.TrimRight(actual[i], " \t\r") {
			return false
		}
	}
	return true
}

func (b *engineMergeBackend) UpdateCheckpoints(ctx context.Context, pr *sappr.SapPullRequest, results []sappr.StepWriteResult) (map[string]string, error) {
	etags := make(map[string]string, len(results)*2)
	for _, r := range results {
		if r.ActualETag == "" || r.Method != "" {
			continue
		}
		if r.ObjectKey != "" {
			etags[r.ObjectKey] = r.ActualETag
		}
		if r.Path != "" {
			etags[r.Path] = r.ActualETag
		}
	}
	var saveErr error
	if pr != nil && strings.TrimSpace(pr.WorkspaceID) != "" && len(etags) > 0 {
		scope, ok := sappr.ExecutionScopeFromContext(ctx)
		if !ok {
			scope = sappr.PRExecutionScope{WorkspaceID: strings.TrimSpace(pr.WorkspaceID), OwnerThreadID: effectivePROwnerThreadID(ctx, pr), ProfileID: strings.TrimSpace(pr.ProfileID), LegacyFallback: strings.TrimSpace(pr.OwnerThreadID) == ""}
		} else if err := scope.ValidateAgainstPR(pr.WorkspaceID, pr.OwnerThreadID, pr.ProfileID); err != nil {
			return etags, err
		}
		saveErr = b.engine.updateBindingBaselineETags(ctx, scope, results)
	}
	return etags, saveErr
}

func (e *Engine) updateBindingBaselineETags(ctx context.Context, scope sappr.PRExecutionScope, results []sappr.StepWriteResult) error {
	if e == nil || len(results) == 0 {
		return nil
	}
	wsID, tid, profID := strings.TrimSpace(scope.WorkspaceID), strings.TrimSpace(scope.OwnerThreadID), strings.TrimSpace(scope.ProfileID)
	if wsID == "" {
		return sappr.NewScopeMissingError(sappr.ErrCodeScopeMissing, "workspace", "Отсутствует workspaceId для обновления baseline.", nil)
	}
	if tid == "" {
		return sappr.NewScopeMissingError(ErrCodeThreadRequired, "owner_thread", msgThreadProfileNotBound, map[string]any{"workspaceId": wsID, "profileId": profID})
	}
	if profID == "" {
		return sappr.NewScopeMissingError(sappr.ErrCodeScopeMissing, "profile", "Отсутствует profileId для обновления baseline.", map[string]any{"workspaceId": wsID, "threadId": tid})
	}
	routeFP, wantSystem, wantClient := strings.TrimSpace(scope.RouteFingerprint), strings.TrimSpace(scope.System), strings.TrimSpace(scope.Client)
	ctx = cmp.Or(ctx, context.Background())
	e.checkpointMu.Lock()
	defer e.checkpointMu.Unlock()
	defer e.lockBindingScope("", tid)()
	return store.RunInTx(ctx, e.kv, func(tx store.KVTx) error {
		rec, err := loadThreadBindingFromTx(tx, tid)
		if err != nil {
			return err
		}
		if rec == nil || rec.Detached || strings.TrimSpace(rec.ProfileID) == "" {
			return sappr.NewScopeMissingError(ErrCodeProfileNotFound, "binding", msgThreadProfileNotBound, map[string]any{"threadId": tid, "profileId": profID, "workspaceId": wsID})
		}
		if actualProf := strings.TrimSpace(rec.ProfileID); actualProf != profID {
			return sappr.NewScopeMismatchError(sappr.ErrCodeScopeMismatch, "profile", profID, actualProf, fmt.Sprintf("Привязка треда %s переключилась с профиля %s на %s; обновление baseline отклонено.", tid, profID, actualProf), map[string]any{"threadId": tid, "expectedProfileId": profID, "actualProfileId": actualProf, "workspaceId": wsID})
		}
		if recFP := strings.TrimSpace(rec.RouteFingerprint); routeFP != "" && recFP != "" && recFP != routeFP {
			return sappr.NewScopeMismatchError(ErrCodeProfileRouteChanged, "route", routeFP, recFP, msgProfileRouteChanged, map[string]any{"threadId": tid, "profileId": profID, "workspaceId": wsID})
		}
		act := rec.activeContext()
		if act == nil {
			return nil
		}
		for _, chk := range []struct {
			code, field, want, got, msg string
			fold                        bool
			extra                       map[string]any
		}{
			{sappr.ErrCodeScopeMismatch, "profile", profID, strings.TrimSpace(act.Profile.ID), "Активный контекст привязки не совпадает с профилем PR; обновление baseline отклонено.", false, map[string]any{"expectedProfileId": profID, "actualProfileId": strings.TrimSpace(act.Profile.ID)}},
			{ErrCodeProfileRouteChanged, "route", routeFP, strings.TrimSpace(act.RouteFingerprint), msgProfileRouteChanged, false, map[string]any{"profileId": profID}},
			{sappr.ErrCodeScopeMismatch, "system", wantSystem, strings.TrimSpace(act.Profile.System), "SAP-система активного контекста не совпадает с областью PR; обновление baseline отклонено.", true, map[string]any{"profileId": profID}},
			{sappr.ErrCodeScopeMismatch, "client", wantClient, strings.TrimSpace(act.Profile.Client), "Мандант активного контекста не совпадает с областью PR; обновление baseline отклонено.", false, map[string]any{"profileId": profID}},
		} {
			if chk.want != "" && chk.got != "" && ((chk.fold && !strings.EqualFold(chk.got, chk.want)) || (!chk.fold && chk.got != chk.want)) {
				d := map[string]any{"threadId": tid}
				maps.Copy(d, chk.extra)
				return sappr.NewScopeMismatchError(chk.code, chk.field, chk.want, chk.got, chk.msg, d)
			}
		}
		if len(act.Baselines) == 0 {
			return nil
		}
		changed := false
		for _, r := range results {
			if r.ActualETag == "" || r.Method != "" {
				continue
			}
			isPart := r.IsClassPart || (r.Path != "" && isClassPartFilePath(r.Path))
			partName := ""
			if isPart {
				if cp, ok := gitworktree.ParseClassPartPath(r.Path); ok {
					partName = strings.ToLower(strings.TrimSpace(cp.Part))
				}
				if partName == "" {
					continue
				}
			}
			matchedKey := ""
			if r.ObjectKey != "" {
				if _, ok := act.Baselines[r.ObjectKey]; ok {
					matchedKey = r.ObjectKey
				} else {
					for k := range act.Baselines {
						if strings.EqualFold(k, r.ObjectKey) {
							matchedKey = k
							break
						}
					}
				}
			}
			if matchedKey == "" && strings.TrimSpace(r.Path) != "" {
				wantPath := normalizeStepPath(r.Path)
				for k, bl := range act.Baselines {
					if slices.ContainsFunc(bl.Paths, func(p string) bool { return normalizeStepPath(p) == wantPath }) {
						matchedKey = k
						break
					}
				}
			}
			if matchedKey == "" {
				continue
			}
			bl := act.Baselines[matchedKey]
			if isPart {
				if bl.PartEtag(partName) != r.ActualETag {
					if bl.PartEtags == nil {
						bl.PartEtags = map[string]string{}
					}
					bl.PartEtags[partName] = r.ActualETag
					act.Baselines[matchedKey], changed = bl, true
				}
			} else if bl.Etag != r.ActualETag {
				bl.Etag = r.ActualETag
				act.Baselines[matchedKey], changed = bl, true
			}
		}
		if !changed {
			return nil
		}
		rec.saveActiveContext(*act)
		rec.UpdatedAt = e.bindingNow().UTC().Format(time.RFC3339Nano)
		return saveThreadBindingInTx(tx, *rec)
	})
}

func (b *engineMergeBackend) TriggerChildRecheck(ctx context.Context, childPR *sappr.SapPullRequest) {
	if childPR != nil {
		_, _ = b.engine.StartPrChecks(ctx, childPR.ID, nil)
	}
}

func (b *engineMergeBackend) RecordAudit(ctx context.Context, ev sappr.MergeAuditEvent) {
	if b.engine.audit == nil {
		return
	}
	meta := cloneMapNonNil(ev.Metadata)
	meta["prId"], meta["prNumber"], meta["commitOid"] = ev.PrID, ev.PrNumber, ev.CommitOID
	if ev.Transport != "" {
		meta["transport"] = ev.Transport
	}
	if ev.ApprovalGrantID != "" {
		meta["approvalGrantId"] = ev.ApprovalGrantID
	}
	actor := "human"
	if ev.Actor.Kind == "system" {
		actor = "system"
	}
	b.engine.audit.Record(ctx, store.AuditEventDraft{
		Actor: actor, Kind: "execute", WorktreeID: ev.WorkspaceID, Tool: ev.Action, Operation: ev.Action,
		ProposalID: ev.PrID, Decision: string(policy.DecisionConfirm), Outcome: ev.Outcome,
		ErrorCode: ev.ErrorCode, ErrorMessage: ev.ErrorMessage, Metadata: meta,
	}, store.SanitizeOptions{Credentials: diagnostics.Credentials{}})
}

func (b *engineMergeBackend) EmitPrChanged(pr *sappr.SapPullRequest) {
	b.engine.emitPrChanged(pr)
}

func materializeInlineWriteSourceClassParts(req *sappr.CommitRequest) {
	if req == nil || len(req.Steps) == 0 {
		return
	}
	for _, raw := range req.Steps {
		opName, args := parseMergeStepRaw(sappr.MergeStep{Raw: raw})
		if opName != "" && opName != "sap_write_source" {
			continue
		}
		var top struct{ ObjectType, ObjectName, Type, Name, Path, Method, Section string }
		_ = json.Unmarshal(raw, &top)
		if sappr.CanonicalObjectType(cmp.Or(strFromMap(args, "type"), strFromMap(args, "objectType"), top.ObjectType, top.Type)) != "CLASS" {
			continue
		}
		if strings.TrimSpace(cmp.Or(strFromMap(args, "method"), top.Method)) != "" || strings.TrimSpace(cmp.Or(strFromMap(args, "section"), top.Section)) != "" {
			continue
		}
		clsName := strings.ToUpper(strings.TrimSpace(cmp.Or(strFromMap(args, "name"), strFromMap(args, "objectName"), top.ObjectName, top.Name)))
		if clsName == "" {
			continue
		}
		parts := normalizeClassPartsArg(args)
		if len(parts) == 0 {
			continue
		}
		mainPath := strings.TrimSpace(cmp.Or(strFromMap(args, "path"), top.Path))
		if mainPath == "" {
			clsKey := sappr.CanonicalObjectKey("CLASS", clsName)
			for _, to := range req.TouchedObjects {
				if sappr.CanonicalObjectKey(to.ObjectType, to.ObjectName) == clsKey {
					for _, p := range to.Paths {
						if !isClassPartFilePath(p) {
							mainPath = p
							break
						}
					}
				}
			}
		}
		dir := "src"
		if mainPath != "" {
			if d := filepath.ToSlash(filepath.Dir(filepath.FromSlash(mainPath))); d != "" && d != "." && d != "/" {
				dir = d
			}
		}
		safeName := strings.ToLower(strings.ReplaceAll(clsName, "/", "#"))
		for _, pn := range []string{"macros", "locals_def", "locals_imp", "testclasses"} {
			partLines, ok := parts[pn]
			if !ok || len(partLines) == 0 {
				continue
			}
			partPath := dir + "/" + safeName + ".clas." + pn + ".abap"
			if _, exists := req.Files[partPath]; !exists {
				if _, existsAfter := req.AfterFiles[partPath]; !existsAfter {
					if req.Files == nil {
						req.Files = map[string][]byte{}
					}
					req.Files[partPath] = []byte(strings.Join(partLines, "\n") + "\n")
				}
			}
		}
	}
}

func (e *Engine) PrepareAndCommitPR(ctx context.Context, req sappr.CommitRequest) (*sappr.CommitResult, error) {
	if e.prMgr == nil {
		return nil, errors.New("SAP PR subsystem is not initialized")
	}
	materializeInlineWriteSourceClassParts(&req)
	if len(req.Files) > 0 && e.prMgr.Blobs() != nil {
		blobs, afterFiles := e.prMgr.Blobs(), make(map[string]string, len(req.Files)+len(req.AfterFiles))
		maps.Copy(afterFiles, req.AfterFiles)
		var mu sync.Mutex
		var firstErr error
		var wg sync.WaitGroup
		for path, content := range req.Files {
			p, data := path, content
			wg.Add(1)
			go func() {
				defer wg.Done()
				sha, err := blobs.Put(ctx, data)
				mu.Lock()
				if err != nil && firstErr == nil {
					firstErr = err
				} else if err == nil {
					afterFiles[p] = sha
				}
				mu.Unlock()
			}()
		}
		wg.Wait()
		if firstErr != nil {
			return nil, firstErr
		}
		req.AfterFiles, req.Files = afterFiles, nil
	}
	res, err := e.prMgr.Commit(ctx, req)
	if err != nil {
		return nil, err
	}
	if res != nil && res.PR != nil {
		e.emitPrChanged(res.PR)
		_, _ = e.StartPrChecks(ctx, res.PR.ID, nil)
	}
	return res, nil
}

func (b *engineMergeBackend) EmitMergeProgress(ev sappr.MergeProgressEvent) {
	if b.engine.notifier == nil {
		return
	}
	_ = b.engine.notifier.UIEvent("sap.pr.mergeProgress", map[string]any{
		"repository": ev.Repository, "profileId": ev.ProfileID, "workspaceId": ev.WorkspaceID, "prId": ev.PrID,
		"prNumber": ev.PrNumber, "jobId": ev.JobID, "phase": ev.Phase, "completedSteps": ev.CompletedSteps,
		"totalSteps": ev.TotalSteps, "label": ev.Label, "pct": ev.Pct, "stepStates": ev.StepStates,
	})
}

func (e *Engine) extractStepCheckSource(ctx context.Context, head *sappr.SapPrCommit, synced map[string]string, st sappr.MergeStep) (string, map[string][]string, bool, bool, error) {
	opName, args := parseMergeStepRaw(st)
	if (opName != "" && opName != "sap_write_source") || strFromMap(args, "method") != "" || strFromMap(args, "section") != "" || (st.Path != "" && isClassPartFilePath(st.Path)) {
		return "", nil, false, false, nil
	}
	parts := normalizeClassPartsArg(args)
	target, err := e.resolvePRTarget(ctx, head, synced, st.Path, args)
	if err != nil {
		return "", nil, false, false, err
	}
	if !target.Found {
		return "", parts, false, true, nil
	}
	return target.Source, parts, true, true, nil
}

func toStringSliceAny(v any) ([]string, bool) {
	switch s := v.(type) {
	case []string:
		return append([]string(nil), s...), true
	case []any:
		out := make([]string, 0, len(s))
		for _, item := range s {
			if str, ok := item.(string); ok {
				out = append(out, str)
			}
		}
		return out, true
	}
	return nil, false
}
