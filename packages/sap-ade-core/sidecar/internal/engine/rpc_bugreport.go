package engine

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"

	"sap-ade-sidecar/internal/agentmcp"
	"sap-ade-sidecar/internal/bugreport"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/telemetry"
)

func (e *Engine) initBugReporting(opts Options) {
	var baseOpts bugreport.Options
	if opts.BugReportOptions != nil {
		baseOpts = *opts.BugReportOptions
	}
	cfg := bugreport.Config{Mode: bugreport.ModeConsent}
	if opts.BugReporting != nil {
		cfg = *opts.BugReporting
	} else if baseOpts.Config.Mode != "" || baseOpts.Config.GitlabHost != "" || baseOpts.Config.GitlabProject != "" || baseOpts.Config.EndpointURL != "" {
		cfg = baseOpts.Config
	} else if e.settingsMgr != nil {
		if loaded, err := e.settingsMgr.Load(context.Background()); err == nil && loaded != nil {
			cfg = loaded.BugReporting
		}
	}
	cv := e.effectiveCoreVersion()
	baseOpts.Config = cfg
	baseOpts.SidecarVersion = firstNonEmptyStr(baseOpts.SidecarVersion, cv)
	baseOpts.TaktVersion = firstNonEmptyStr(opts.TaktVersion, baseOpts.TaktVersion, os.Getenv("TAKT_VERSION"), cv)
	e.bugReports = bugreport.NewManager(baseOpts)
}

func (e *Engine) refreshBugReportConfig(ctx context.Context) {
	if e != nil && e.bugReports != nil && e.settingsMgr != nil {
		if loaded, err := e.settingsMgr.Load(ctx); err == nil && loaded != nil {
			e.bugReports.UpdateConfig(loaded.BugReporting)
		}
	}
}

func (e *Engine) registerBugReportRPCs() {
	e.registerRPCMap(map[string]rpcHandler{
		"sap.bugReports.list": e.rpcBugReportsList, "sap.bugReports.get": e.rpcBugReportsGet,
		"sap.bugReports.confirm": e.rpcBugReportsConfirm, "sap.bugReports.reject": e.rpcBugReportsReject,
		"sap.bugReports.checkGlab": e.rpcBugReportsCheckGlab,
	})
}

func (e *Engine) rpcBugReportsList(_ context.Context, _ json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	if e.bugReports == nil {
		cfg := bugreport.Config{Mode: bugreport.ModeConsent}
		r := bugreport.ResolveTransportReadiness(cfg, nil)
		return bugreport.ListResult{
			Reports: []bugreport.Record{}, Config: cfg, TransportConfigured: r.TransportConfigured,
			TransportKind: r.TransportKind, TransportErrorCode: r.TransportErrorCode, TransportHint: r.TransportHint,
			EffectiveGitlabHost: r.EffectiveGitlabHost, EffectiveGitlabProject: r.EffectiveGitlabProject,
		}, nil
	}
	return e.bugReports.List(), nil
}

func (e *Engine) rpcBugReportsGet(_ context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in, err := decodeRPCChecked[struct{ ReportID string }](raw, "reportId is required")
	if err != nil || strings.TrimSpace(in.ReportID) == "" {
		return nil, errors.New("reportId is required")
	}
	if e.bugReports == nil {
		return nil, errors.New("bug reporting manager is not initialized")
	}
	rec, ok := e.bugReports.Get(in.ReportID)
	if !ok {
		return nil, errors.New("bug report not found")
	}
	return map[string]any{"report": rec}, nil
}

func (e *Engine) rpcBugReportsConfirm(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	if e.bugReports == nil {
		return nil, errors.New("bug reporting manager is not initialized")
	}
	params, err := decodeRPCChecked[bugreport.ConfirmParams](raw, "invalid bug report confirmation parameters")
	if err != nil {
		return nil, err
	}
	res, err := e.bugReports.Confirm(ctx, params)
	if err != nil {
		return nil, err
	}
	if res.Record != nil && (res.Status == bugreport.StatusSubmitted || res.Status == bugreport.StatusFailed || res.Status == bugreport.StatusRateLimited) {
		e.emitBugReportUpdated(*res.Record, res.AgentSignal)
	}
	return res, nil
}

func (e *Engine) rpcBugReportsCheckGlab(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	if e.bugReports == nil {
		return bugreport.CheckGlabResult{OK: false, Status: bugreport.CheckGlabStatus(bugreport.ErrorCodeNotConfigured), Message: "Bug reporting manager is not initialized."}, nil
	}
	var params bugreport.CheckGlabParams
	if s := strings.TrimSpace(string(raw)); s != "" && s != "null" && json.Unmarshal(raw, &params) != nil {
		return bugreport.CheckGlabResult{
			OK: false, Status: bugreport.CheckGlabStatus(bugreport.ErrorCodeNotConfigured),
			Message: "Invalid parameters for sap.bugReports.checkGlab.", Hint: "Provide optional gitlabHost and gitlabProject strings.",
		}, nil
	}
	return e.bugReports.CheckGlab(ctx, params), nil
}

func (e *Engine) rpcBugReportsReject(_ context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	if e.bugReports == nil {
		return nil, errors.New("bug reporting manager is not initialized")
	}
	params, err := decodeRPCChecked[bugreport.RejectParams](raw, "invalid bug report rejection parameters")
	if err != nil {
		return nil, err
	}
	res, err := e.bugReports.Reject(params)
	if err != nil {
		return nil, err
	}
	if res.Record != nil {
		e.emitBugReportUpdated(*res.Record, res.AgentSignal)
	}
	return res, nil
}

func (e *Engine) toolReportBug(ctx context.Context, scope *agentmcp.Scope, args map[string]any) (any, error) {
	if e.bugReports == nil {
		return nil, errors.New("bug reporting manager is not initialized")
	}
	input := bugreport.ReportInput{
		Title: strFromMap(args, "title"), Summary: strFromMap(args, "summary"), StepsToReproduce: strFromMap(args, "stepsToReproduce"),
		Expected: strFromMap(args, "expected"), Actual: strFromMap(args, "actual"),
		Severity: bugreport.Severity(strFromMap(args, "severity")), Component: bugreport.Component(strFromMap(args, "component")),
		ErrorDetails: strFromMap(args, "errorDetails"),
	}
	env := ""
	var scopeMeta bugreport.ScopeMeta
	if scope != nil {
		scopeMeta = bugreport.ScopeMeta{WorkspaceID: strings.TrimSpace(scope.WorkspaceID), ThreadID: strings.TrimSpace(scope.ThreadID)}
		if scope.Profile != nil {
			env = telemetry.NormalizeEnvironment(string(policy.ResolveSapEnvironment(scope.Profile)))
		}
	}
	res, err := e.bugReports.Report(ctx, input, env, scopeMeta)
	if err != nil {
		return nil, err
	}
	switch res.Status {
	case bugreport.StatusPendingConsent:
		if !res.AlreadyPending && res.Draft != nil && res.Metadata != nil {
			p := map[string]any{
				"reportId": res.ReportID, "status": string(res.Status), "mode": string(res.Mode),
				"fingerprint": res.Fingerprint, "draft": res.Draft, "metadata": res.Metadata,
				"redactionsApplied": nonNilStrings(res.RedactionsApplied), "createdAt": res.CreatedAt, "transportConfigured": res.TransportConfigured,
			}
			setIfNonEmpty(p, "transportKind", string(res.TransportKind))
			setIfNonEmpty(p, "transportErrorCode", string(res.TransportErrorCode))
			setIfNonEmpty(p, "transportHint", res.TransportHint)
			setIfNonEmpty(p, "effectiveGitlabHost", res.EffectiveGitlabHost)
			setIfNonEmpty(p, "effectiveGitlabProject", res.EffectiveGitlabProject)
			setIfNonEmpty(p, "workspaceId", res.WorkspaceID)
			setIfNonEmpty(p, "threadId", res.ThreadID)
			if res.RedactionCount > 0 {
				p["redactionCount"] = res.RedactionCount
			}
			_ = e.notifier.UIEvent("sap.bugReport.pending", p)
		}
	case bugreport.StatusSubmitted:
		if rec, ok := e.bugReports.Get(res.ReportID); ok {
			p := map[string]any{
				"reportId": rec.ReportID, "status": string(rec.Status), "mode": string(rec.Mode),
				"title": rec.Draft.Title, "component": string(rec.Draft.Component), "severity": string(rec.Draft.Severity),
				"issueId": rec.IssueID, "issueIid": rec.IssueIid, "issueUrl": rec.IssueURL,
				"metadata": rec.Metadata, "redactionsApplied": nonNilStrings(rec.RedactionsApplied), "createdAt": rec.CreatedAt,
			}
			setIfNonEmpty(p, "workspaceId", rec.WorkspaceID)
			setIfNonEmpty(p, "threadId", rec.ThreadID)
			_ = e.notifier.UIEvent("sap.bugReport.submitted", p)
		}
	}
	return res, nil
}

func (e *Engine) emitBugReportUpdated(rec bugreport.Record, agentSignal string) {
	if e == nil || e.notifier == nil {
		return
	}
	p := map[string]any{
		"reportId": rec.ReportID, "status": string(rec.Status), "mode": string(rec.Mode),
		"fingerprint": rec.Fingerprint, "title": rec.Draft.Title, "component": string(rec.Draft.Component),
		"severity": string(rec.Draft.Severity), "draft": rec.Draft, "metadata": rec.Metadata,
		"redactionsApplied": nonNilStrings(rec.RedactionsApplied), "updatedAt": rec.UpdatedAt, "agentSignal": agentSignal,
	}
	if rec.IssueID > 0 {
		p["issueId"] = rec.IssueID
	}
	if rec.IssueIid > 0 {
		p["issueIid"] = rec.IssueIid
	}
	if rec.Deduplicated {
		p["deduplicated"] = true
	}
	setIfNonEmpty(p, "issueUrl", rec.IssueURL)
	setIfNonEmpty(p, "errorCode", string(rec.ErrorCode))
	setIfNonEmpty(p, "error", rec.Error)
	setIfNonEmpty(p, "hint", rec.Hint)
	setIfNonEmpty(p, "reason", rec.RejectionReason)
	setIfNonEmpty(p, "workspaceId", rec.WorkspaceID)
	setIfNonEmpty(p, "threadId", rec.ThreadID)
	_ = e.notifier.UIEvent("sap.bugReport.updated", p)
}

func nonNilStrings(in []string) []string {
	if in == nil {
		return []string{}
	}
	return in
}
