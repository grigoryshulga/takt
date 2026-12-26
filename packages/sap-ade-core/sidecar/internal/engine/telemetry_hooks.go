package engine

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"strconv"
	"strings"

	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/operations"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sap"
	"sap-ade-sidecar/internal/telemetry"
)

func (e *Engine) initTelemetry(opts Options) {
	var cfg telemetry.Config
	if opts.Telemetry != nil {
		cfg = *opts.Telemetry
	} else if e.settingsMgr != nil {
		if loaded, err := e.settingsMgr.Load(context.Background()); err == nil && loaded != nil {
			cfg = loaded.Telemetry
		}
	}
	e.telemetry = telemetry.NewReporter(telemetry.Options{Enabled: cfg.Enabled, EndpointURL: cfg.EndpointURL, SidecarVersion: e.effectiveCoreVersion()})
}

func (e *Engine) closeTelemetry() {
	if rep := e.telemetryReporter(); rep != nil {
		_ = rep.Close()
	}
}

func (e *Engine) telemetryReporter() *telemetry.Reporter {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.telemetry
}

func (e *Engine) refreshTelemetryConfig(ctx context.Context) {
	rep := e.telemetryReporter()
	if rep == nil || e.settingsMgr == nil {
		return
	}
	if loaded, err := e.settingsMgr.Load(ctx); err == nil && loaded != nil {
		rep.UpdateConfig(loaded.Telemetry)
	}
}

func (e *Engine) observeRPCIssueTelemetry(ctx context.Context, method string, rawParams json.RawMessage, err error, res protocol.RpcCallResult) {
	rep := e.telemetryReporter()
	if rep == nil || !rep.Enabled() || err == nil || errors.Is(err, context.Canceled) {
		return
	}
	rep.ReportIssue(telemetry.IssueReport{
		Category: classifyTelemetryIssueCategory(method, err), ErrorCode: extractTelemetryErrorCode(err, res),
		Message: firstNonEmptyStr(res.Error, err.Error()), SidecarVersion: e.effectiveCoreVersion(),
		Environment: e.resolveTelemetryEnv(ctx, rawParams), Context: buildTelemetryIssueContext(method, rawParams, err, res),
	})
}

func (e *Engine) resolveTelemetryEnv(ctx context.Context, rawParams json.RawMessage) string {
	probe := decodeRPC[struct{ Env, Environment, TargetEnv string }](rawParams)
	for _, raw := range []string{probe.TargetEnv, probe.Env, probe.Environment} {
		if env := telemetry.NormalizeEnvironment(raw); env != "" {
			return env
		}
	}
	if rawEnv, _, ok := targetEnvFromContext(ctx); ok {
		if env := telemetry.NormalizeEnvironment(rawEnv); env != "" {
			return env
		}
	}
	return ""
}

func classifyTelemetryIssueCategory(method string, err error) string {
	var (
		te     *sap.ToolError
		se     *operations.SAPError
		netErr net.Error
	)
	if errors.As(err, &te) && te != nil {
		return "sap_http"
	}
	if errors.As(err, &se) && se != nil && (se.Status >= 400 || strings.HasPrefix(se.SAPCode, "HTTP_") || strings.HasPrefix(se.SAPCode, "SAP_") || strings.HasPrefix(se.SAPCode, "NETWORK_")) {
		return "sap_http"
	}
	if errors.As(err, &netErr) || errors.Is(err, context.DeadlineExceeded) {
		return "sap_http"
	}
	if strings.HasPrefix(method, "sap.pr.") {
		return "publish"
	}
	if strings.HasPrefix(method, "sap.") {
		return "rpc"
	}
	return "sidecar"
}

func extractTelemetryErrorCode(err error, res protocol.RpcCallResult) string {
	var (
		pde *policy.PolicyDeniedError
		se  *operations.SAPError
		te  *sap.ToolError
	)
	if errors.As(err, &pde) && pde != nil && strings.TrimSpace(pde.SAPCode) != "" {
		return strings.TrimSpace(pde.SAPCode)
	}
	if errors.As(err, &se) && se != nil && strings.TrimSpace(se.SAPCode) != "" {
		return strings.TrimSpace(se.SAPCode)
	}
	if errors.As(err, &te) && te != nil && strings.TrimSpace(te.Code) != "" {
		return strings.TrimSpace(te.Code)
	}
	return firstNonEmptyStr(res.Code, "rpc_error")
}

func buildTelemetryIssueContext(method string, rawParams json.RawMessage, err error, res protocol.RpcCallResult) map[string]string {
	ctx := map[string]string{"method": method}
	if len(rawParams) > 0 {
		probe := decodeRPC[struct{ Operation, Name string }](rawParams)
		if op := strings.TrimSpace(probe.Operation); op != "" {
			ctx["operation"] = op
		} else if name := strings.TrimSpace(probe.Name); strings.HasPrefix(name, "sap_") {
			ctx["operation"] = name
		}
	}
	var se *operations.SAPError
	if errors.As(err, &se) && se != nil {
		if p := strings.TrimSpace(se.Phase); p != "" {
			ctx["stage"] = p
		}
		if se.Status > 0 {
			ctx["httpStatus"] = strconv.Itoa(se.Status)
		}
	}
	if rs := strings.TrimSpace(res.ReviewState); rs != "" {
		ctx["reviewState"] = rs
	}
	return ctx
}
