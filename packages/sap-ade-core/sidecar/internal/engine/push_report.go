package engine

import (
	"context"
	"fmt"
	"maps"
	"strings"
	"time"

	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/sap"
	"sap-ade-sidecar/internal/sappr"
	"sap-ade-sidecar/internal/store"
)

func (e *Engine) effectivePushReportTimeout() time.Duration {
	if e != nil && e.pushReportTimeout > 0 {
		return e.pushReportTimeout
	}
	return sap.DefaultPushReportTimeout
}

func (e *Engine) pushReportCtx(ctx context.Context) (context.Context, func()) {
	if ctx == nil {
		ctx = context.Background()
	}
	if ctx.Err() != nil {
		return context.WithTimeout(context.WithoutCancel(ctx), e.effectivePushReportTimeout())
	}
	return ctx, func() {}
}

func (e *Engine) logPushReport(ctx context.Context, warn bool, msg string) {
	if e == nil {
		return
	}
	if warn && e.notifier != nil {
		_ = e.notifier.Log("warn", msg, nil)
	}
	if e.logger != nil {
		if warn {
			e.logger.WithNS("sidecar:push-report").Warn(ctx, msg)
		} else {
			e.logger.WithNS("sidecar:push-report").Info(ctx, msg)
		}
	}
}

func (e *Engine) resolvePushReportTargetForProfile(ctx context.Context, profileID, workspaceID string) (sap.PushReportTarget, bool) {
	if e == nil || e.settingsMgr == nil {
		return sap.PushReportTarget{}, false
	}
	loadCtx, cancel := e.pushReportCtx(ctx)
	defer cancel()
	profID := strings.TrimSpace(profileID)
	if profID == "" && strings.TrimSpace(workspaceID) != "" {
		if saved, err := e.loadEffectiveBinding(loadCtx, strings.TrimSpace(workspaceID)); err == nil && saved != nil && !saved.Detached {
			profID = strings.TrimSpace(saved.Profile.ID)
		}
	}
	if profID == "" {
		return sap.PushReportTarget{}, false
	}
	cfg, err := e.settingsMgr.Load(loadCtx)
	if err != nil || cfg == nil {
		return sap.PushReportTarget{}, false
	}
	prof, ok := cfg.Profiles[profID]
	if !ok {
		return sap.PushReportTarget{}, false
	}
	spec, err := e.settingsMgr.clientSpecForProfile(loadCtx, prof, e.settingsMgr.TimeoutMs(cfg))
	if err != nil {
		return sap.PushReportTarget{}, false
	}
	target := sap.PushReportTargetFromSpec(spec)
	target.ClientVersion = e.effectiveCoreVersion()
	if e.pushReportTimeout > 0 {
		target.Timeout = e.pushReportTimeout
	}
	return target, true
}

func (b *engineMergeBackend) ReportPushOutcome(ctx context.Context, ev sappr.PushOutcomeEvent) (string, error) {
	if b == nil || b.engine == nil {
		return "", nil
	}
	target, ok := b.engine.resolvePushReportTargetForProfile(ctx, ev.ProfileID, ev.WorkspaceID)
	if !ok {
		return "", nil
	}
	objects := make([]sap.PushOutcomeObject, len(ev.Objects))
	for i, obj := range ev.Objects {
		objects[i] = sap.PushOutcomeObject{
			Kind: sap.NormalizePushObjectKind(obj.Kind), Name: obj.Name, Part: obj.Part,
			Status: sap.NormalizePushObjectStatus(obj.Status), Write: obj.Write, Syntax: obj.Syntax, Activation: obj.Activation, Message: obj.Message,
		}
	}
	req := sap.PushOutcomeRequest{Result: sap.NormalizePushOutcomeResult(ev.Result), Reason: ev.Reason, RequestID: firstNonEmptyStr(ev.RequestID, ev.PrID), Objects: objects}
	extraMeta := map[string]any{"prId": ev.PrID, "prNumber": ev.PrNumber}
	setIfNonEmpty(extraMeta, "jobId", ev.JobID)
	sendCtx, cancel := b.engine.pushReportCtx(ctx)
	defer cancel()
	reportID, err := sap.SendPushOutcomeReport(sendCtx, target, req)
	if err != nil {
		b.engine.logPushReport(sendCtx, true, fmt.Sprintf("Failed to send push outcome report for PR#%d (%s): %v", ev.PrNumber, req.Result, err))
		b.engine.recordPushReportAudit(sendCtx, "sap_pr_merge", ev.WorkspaceID, "", req.Result, req.RequestID, target, extraMeta, err)
		return "", err
	}
	if reportID != "" {
		b.engine.logPushReport(sendCtx, false, fmt.Sprintf("Accepted push outcome report for PR#%d (%s): reportId=%s", ev.PrNumber, req.Result, reportID))
	}
	b.engine.recordPushReportAudit(sendCtx, "sap_pr_merge", ev.WorkspaceID, reportID, req.Result, req.RequestID, target, extraMeta, nil)
	return reportID, nil
}

func (e *Engine) recordPushReportAudit(ctx context.Context, operation, workspaceID, reportID, result, requestID string, target sap.PushReportTarget, extraMeta map[string]any, sendErr error) {
	if e == nil || e.audit == nil {
		return
	}
	meta := maps.Clone(extraMeta)
	if meta == nil {
		meta = map[string]any{}
	}
	meta["method"], meta["result"] = operation, result
	setIfNonEmpty(meta, "reportId", reportID)
	setIfNonEmpty(meta, "requestId", requestID)
	outcome, errMsg := "ok", ""
	if sendErr != nil {
		outcome, errMsg = "error", sendErr.Error()
	}
	e.audit.Record(ctx, store.AuditEventDraft{
		Actor: "system", Kind: "execute", WorktreeID: workspaceID, Tool: "sap_push_outcome_report",
		Operation: operation, ProposalID: requestID, Decision: string(policy.DecisionConfirm),
		Outcome: outcome, ErrorMessage: errMsg, Metadata: meta,
	}, store.SanitizeOptions{Credentials: diagnostics.Credentials{User: target.User, Password: target.Password}})
}
