package agentmcp

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sap-ade-sidecar/internal/codeexec"
	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/operations/spec"
	"sap-ade-sidecar/internal/protocol"
	"time"
)

const (
	UIURIScheme              = "ui://sap-ade"
	ToolCodeExecute          = "sap_code_execute"
	ToolUIConfirmCodeExecute = "sap_ui_confirm_code_execute"
	ToolUIDismissCodeExecute = "sap_ui_dismiss_code_execute"
	UICodeExecURI            = UIURIScheme + "/code-exec"
)

func IsCodeExecTool(name string) bool { _, ok := lookupSpec(name, spec.SurfaceMCPCodeExec); return ok }
func IsCodeExecUIActionTool(name string) bool {
	return name == ToolUIConfirmCodeExecute || name == ToolUIDismissCodeExecute
}
func isCodeExecToolAllowedInProfile(n string, p RoleProfile) bool {
	return IsCodeExecTool(n) && (p == ProfileFull || p == ProfileAbapAuthor)
}
func (d *Dispatcher) CodeExec() *codeexec.Manager { return derefOr(d, Dispatcher{}).codeExec }
func initCodeExecManager(cfg DispatcherConfig) *codeexec.Manager {
	if cfg.CodeExec != nil {
		return cfg.CodeExec
	}
	return codeexec.NewManager(codeexec.ManagerOptions{Clock: codeexec.FuncClock(cfg.Now)})
}
func CodeExecToolDescriptors() []protocol.McpToolDescriptor {
	execID, tok := jStr(128, ""), jObj{"type": "string", "minLength": 16, "maxLength": 128}
	bDef := func(d string) jObj { return jObj{"type": "boolean", "default": false, "description": d} }
	mk := func(name, desc, title, vis string, idem, ow bool, props jObj, req ...string) protocol.McpToolDescriptor {
		op, ok := spec.Lookup(name)
		if !ok || op.Name != name || !op.HasSurface(spec.SurfaceMCPCodeExec) {
			panic(fmt.Sprintf("agentmcp: code-exec tool %q missing from spec", name))
		}
		return protocol.McpToolDescriptor{
			Name: name, Description: desc, InputSchema: jStrict(props, req...),
			Annotations: jObj{"readOnlyHint": op.MCPReadOnlyHint, "destructiveHint": false, "idempotentHint": idem, "openWorldHint": ow, "title": title},
			Meta:        jObj{"ui": jObj{"resourceUri": UICodeExecURI, "visibility": []string{vis}}},
		}
	}
	return []protocol.McpToolDescriptor{
		mk(ToolCodeExecute, "Propose or run Phase 1A DEV-only ABAP code execution (mode=\"call\") with forced ROLLBACK WORK, HITL approval, and redaction.", "Execute ABAP code in DEV (Phase 1A)", "model", false, true, jObj{"mode": jEnum("call", "snippet"), "purpose": jObj{"type": "string", "minLength": codeexec.MinPurposeRunes, "maxLength": codeexec.MaxPurposeRunes}, "dryRun": bDef("Preflight only."), "commit": bDef("Defaults to false (forced ROLLBACK WORK)."), "timeoutMs": jObj{"type": "integer", "minimum": codeexec.MinTimeoutMs, "maximum": codeexec.MaxTimeoutMs, "default": codeexec.DefaultTimeoutMs}, "functionName": jObj{"type": "string", "maxLength": 40}, "parameters": jObj{"type": "object"}, "steps": jObj{"type": "array", "maxItems": codeexec.MaxCallSteps, "items": jObj{"type": "object"}}, "targetEnv": jObj{"type": "string"}}, "mode", "purpose"),
		mk(ToolUIConfirmCodeExecute, "Confirm and execute a pending DEV ABAP code execution plan using its one-time confirmation token.", "Confirm DEV ABAP execution", "app", false, true, jObj{"executionId": execID, "effectiveCodeDigest": tok, "confirmationToken": tok, "acknowledgeDbCommit": bDef("Required for commit=true."), "grantObjectAllowance": bDef("Optional 15m ROLLBACK-only allowance.")}, "executionId", "effectiveCodeDigest", "confirmationToken"),
		mk(ToolUIDismissCodeExecute, "Dismiss a pending DEV ABAP code execution plan and burn its confirmation token.", "Dismiss DEV ABAP execution", "app", true, false, jObj{"executionId": execID, "confirmationToken": tok, "reason": jObj{"type": "string", "maxLength": 240}}, "executionId", "confirmationToken"),
	}
}
func validateCodeExecArgs(toolName string, args jObj) error {
	if args == nil {
		return fmt.Errorf("%s: arguments object is required", toolName)
	}
	for _, d := range CodeExecToolDescriptors() {
		if d.Name == toolName {
			return validateAgainstJSONSchema("in:"+toolName, mapOf(d.InputSchema), args)
		}
	}
	return fmt.Errorf("unknown code execution tool %q", toolName)
}
func (d *Dispatcher) resolveCodeExecPolicy(ctx context.Context, scope *Scope) policy.CodeExecProfilePolicy {
	if d != nil && d.cfg.CodeExecPolicyFunc != nil {
		return d.cfg.CodeExecPolicyFunc(ctx, scope)
	}
	return policy.CodeExecProfilePolicy{}
}
func (d *Dispatcher) appendCodeExecTools(ctx context.Context, scope *Scope, p RoleProfile, base []protocol.McpToolDescriptor) []protocol.McpToolDescriptor {
	if d == nil || d.codeExec == nil || scope == nil || scope.Profile == nil || (p != ProfileFull && p != ProfileAbapAuthor) || policy.ResolveCodeExecEnvironment(scope.Profile) != policy.EnvDEV {
		return base
	}
	pol := d.resolveCodeExecPolicy(ctx, scope)
	if pol.AllowCodeExecution == nil || !*pol.AllowCodeExecution || pol.ReadOnly || (pol.AllowWrites != nil && !*pol.AllowWrites) {
		return base
	}
	return appendUniqueTools(base, CodeExecToolDescriptors(), nil)
}
func (d *Dispatcher) guardUnitTestPolicy(ctx context.Context, scope *Scope, effProf *policy.ProfileInfo, rawTargetEnv string) error {
	tr := trim(rawTargetEnv)
	if scope == nil && effProf == nil && tr == "" {
		return nil
	}
	var env policy.Environment
	if tr != "" {
		norm, ok := policy.NormalizeCodeExecEnvironment(tr)
		env = pick(ok, norm, policy.EnvUnknown)
	}
	return policy.AssertUnitTestAllowed(policy.UnitTestPolicyInput{Env: env, Profile: cmp.Or(effProf, derefOr(scope, Scope{}).Profile), AllowUnitTestsOnTest: d.resolveCodeExecPolicy(ctx, scope).AllowUnitTestsOnTest})
}
func (d *Dispatcher) callCodeExecTool(ctx context.Context, scope *Scope, tool string, in jObj) (any, error) {
	if d == nil || d.codeExec == nil {
		return nil, codeexec.NewBridgeUnavailableFailure(nil)
	}
	wsID, execID, tok := scopeWorkspaceID(scope), stringFromMap(in, "executionId"), stringFromMap(in, "confirmationToken")
	switch tool {
	case ToolCodeExecute:
		return d.handleCodeExecute(ctx, scope, in)
	case ToolUIConfirmCodeExecute:
		digest := stringFromMap(in, "effectiveCodeDigest")
		if err := d.codeExecTokens.ConsumeConfirm(wsID, execID, digest, tok); err != nil {
			return nil, err
		}
		return d.codeExec.Confirm(ctx, codeexec.ConfirmOptions{ExecutionID: execID, EffectiveCodeDigest: digest, AcknowledgeDbCommit: boolFromMap(in, "acknowledgeDbCommit"), GrantObjectAllowance: boolFromMap(in, "grantObjectAllowance")})
	case ToolUIDismissCodeExecute:
		if err := d.codeExecTokens.ConsumeDismiss(wsID, execID, tok); err != nil {
			return nil, err
		}
		plan, err := d.codeExec.Dismiss(execID)
		if err != nil {
			return nil, err
		}
		return jObj{"executionId": plan.ExecutionID, "state": string(plan.State), "reason": trim(stringFromMap(in, "reason"))}, nil
	}
	return nil, errors.New("Unknown SAP code execution MCP tool.")
}
func (d *Dispatcher) handleCodeExecute(ctx context.Context, scope *Scope, in jObj) (any, error) {
	sc := derefOr(scope, Scope{})
	req := codeexec.Request{
		ProfilePolicy: d.resolveCodeExecPolicy(ctx, scope), Mode: policy.CodeExecMode(stringFromMap(in, "mode")),
		Purpose: stringFromMap(in, "purpose"), Commit: boolFromMap(in, "commit"), DryRun: boolFromMap(in, "dryRun"),
		FunctionName: stringFromMap(in, "functionName"), Parameters: mapOf(in["parameters"]),
		WorkspaceID: sc.WorkspaceID, ThreadID: sc.ThreadID, Principal: sc.Credentials.User, Profile: sc.Profile,
		Sanitize: codeexec.SanitizeOptions{Credentials: sc.Credentials, ExtraSecrets: sc.ExtraSecrets, PIIRedaction: codeexec.PIIRedactionContextual},
	}
	if sc.Profile != nil {
		req.ProfileID, req.ProfileLabel = sc.Profile.ID, cmp.Or(sc.Profile.Label, sc.Profile.Name)
	}
	req.Env = policy.ResolveCodeExecEnvironment(req.Profile)
	if rawTarget := trim(stringFromMap(in, "targetEnv")); rawTarget != "" {
		if norm, ok := policy.NormalizeCodeExecEnvironment(rawTarget); !ok {
			req.Env = policy.EnvUnknown
		} else if req.Env == policy.EnvDEV {
			req.Env = norm
		}
	}
	if raw := in["steps"]; raw != nil {
		if b, err := json.Marshal(raw); err != nil || json.Unmarshal(b, &req.Steps) != nil {
			return nil, failure.New(codeexec.CodeInvalidArguments, "code_exec", failure.EffectNone, failure.RetryNone, "invalid steps payload")
		}
	}
	if n, ok := toSafeInt64(in["timeoutMs"]); ok {
		req.TimeoutMs = int(n)
	}
	outcome, err := d.codeExec.Propose(ctx, req)
	if err != nil {
		return nil, err
	}
	if outcome.State == "dry_run" {
		return jObj{"state": "dry_run", "preflight": outcome.Preflight}, nil
	}
	if outcome.State == "executed" {
		return outcome.ExecutedResult, nil
	}
	p := outcome.Plan
	return jObj{"state": string(p.State), "executionId": p.ExecutionID, "env": string(p.Env), "profileId": p.ProfileID, "profileLabel": p.ProfileLabel, "mode": string(p.Mode), "commit": p.Commit, "enforceRollback": p.EnforceRollback, "requireCommitAck": p.RequireCommitAck, "allowanceEligible": p.AllowanceEligible, "riskClass": p.RiskClass, "effectiveCodeDigest": p.EffectiveCodeDigest, "objectKey": p.ObjectKey, "expiresAt": p.ExpiresAt.UTC().Format(time.RFC3339), "purpose": p.Purpose, "targets": p.Targets, "preflight": outcome.Preflight, "nextAction": "Остановитесь и дождитесь подтверждения или отклонения запуска разработчиком в карточке SAP Code Execution."}, nil
}
func (d *Dispatcher) enrichCodeExecMeta(scope *Scope, toolName string, val any, res *ToolCallResult) {
	if d == nil || res == nil || res.IsError || toolName != ToolCodeExecute {
		return
	}
	m := mapOf(val)
	if execID, digest := stringFromMap(m, "executionId"), stringFromMap(m, "effectiveCodeDigest"); stringFromMap(m, "state") == string(codeexec.PlanStatePendingApproval) && execID != "" && digest != "" {
		if tok, err := d.codeExecTokens.Issue(scopeWorkspaceID(scope), execID, digest); err == nil {
			res.Meta = pick(res.Meta == nil, jObj{}, res.Meta)
			res.Meta["ui"] = jObj{"resourceUri": UICodeExecURI, "confirmationToken": tok, "executionId": execID, "effectiveCodeDigest": digest, "expiresAt": stringFromMap(m, "expiresAt")}
		}
	}
}
