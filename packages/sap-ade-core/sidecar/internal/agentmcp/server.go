package agentmcp

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sap-ade-sidecar/internal/codeexec"
	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/store"
	"slices"
	"sync"
	"time"
)

type taskCtxKey int

const (
	taskProgressKey taskCtxKey = iota + 1
	sessionTasksKey
)

var (
	extraWriteOverride   = wordSet("sap_format sap_checkout sap_bind_transport sap_pr_commit sap_pr_update sap_sandbox_call")
	cacheInvalidateTools = wordSet("sap_checkout sap_bind_transport sap_bind_system")
	skipPolicyTools      = wordSet("sap_task_context sap_bind_system sap_report_bug")
	deniedPolicySAPCodes = wordSet("ENV_POLICY_DENIED ENV_POLICY_CONFIRM_REQUIRED " + policy.CodeLandscapeWriteForbidden + " " + policy.CodeLandscapeCapDenied + " " + policy.CodeLandscapeEnvMissing + " " + policy.CodeLandscapeEnvUnknown + " " + policy.CodeExecEnvForbidden + " " + policy.CodeExecDisabled + " " + policy.CodeExecCommitForbidden + " " + policy.CodeExecConfirmRequired + " " + policy.CodeUnitTestEnvForbidden)
)

func ctxVal[T any](ctx context.Context, k taskCtxKey) (z T) {
	if ctx != nil {
		z, _ = ctx.Value(k).(T)
	}
	return z
}
func withCtx(ctx context.Context, k taskCtxKey, v any) context.Context {
	if v == nil {
		return ctx
	}
	return context.WithValue(ctx, k, v)
}

type (
	Scope struct {
		WorkspaceID, WorktreeRoot, ThreadID string
		Profile                             *policy.ProfileInfo
		Credentials                         diagnostics.Credentials
		ExtraSecrets                        []string
	}
	Backend interface {
		OpenScope(ctx context.Context, identity protocol.McpIdentity) (*Scope, error)
		CallTool(ctx context.Context, scope *Scope, tool string, args jObj) (any, error)
	}
	DynamicToolLister interface {
		ListDynamicTools(ctx context.Context, scope *Scope) []protocol.McpToolDescriptor
	}
	ReadProfileResolver interface {
		ResolveReadProfile(ctx context.Context, scope *Scope, profileID string, tool string) (*policy.ProfileInfo, diagnostics.Credentials, error)
	}
	TextContent struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	ToolCallResult struct {
		Meta              map[string]any `json:"_meta,omitempty"`
		Content           []TextContent  `json:"content"`
		StructuredContent any            `json:"structuredContent,omitempty"`
		IsError           bool           `json:"isError,omitempty"`
	}
	DispatcherConfig struct {
		Backend                                            Backend
		Audit                                              *store.AuditLogger
		RoleProfile                                        RoleProfile
		RoleProfileFunc                                    func(ctx context.Context, scope *Scope) (RoleProfile, error)
		SpillOptions                                       *SpillMiddlewareOptions
		DisableSpill                                       bool
		TimeoutFunc                                        func(ctx context.Context, scope *Scope) time.Duration
		TaskOptions                                        *TaskOptions
		OnNotification                                     NotificationSink
		SkillsDir, ServerName, ServerVersion, Instructions string
		SkillsCatalog                                      *SkillsCatalog
		OnCacheInvalidate                                  func(workspaceID, worktreeRoot string)
		CodeExec                                           *codeexec.Manager
		CodeExecPolicyFunc                                 func(ctx context.Context, scope *Scope) policy.CodeExecProfilePolicy
		Now                                                func() time.Time
	}
	Dispatcher struct {
		cfg                       DispatcherConfig
		tasks                     *taskManager
		skills                    *SkillsCatalog
		approvals, codeExecTokens *ApprovalTokenManager
		codeExec                  *codeexec.Manager
	}
	codedError    interface{ SAPErrorCode() string }
	mcpCodedError struct {
		code, message string
		retry         failure.RetryPolicy
	}
	jsonRPCRequest struct {
		JSONRPC string          `json:"jsonrpc"`
		ID      json.RawMessage `json:"id,omitempty"`
		Method  string          `json:"method"`
		Params  json.RawMessage `json:"params,omitempty"`
	}
	jsonRPCResponse struct {
		JSONRPC string             `json:"jsonrpc"`
		ID      json.RawMessage    `json:"id"`
		Result  any                `json:"result,omitempty"`
		Error   *protocol.RPCError `json:"error,omitempty"`
	}
	commonRPCParams struct {
		ProtocolVersion, Cursor, URI, TaskID, Name string
		Arguments, Task                            json.RawMessage
		Meta                                       jObj `json:"_meta,omitempty"`
	}
)

func FormatResult(value any, isError bool) ToolCallResult {
	return FormatResultForTool("", value, isError)
}
func FormatResultForTool(tool string, value any, isError bool) ToolCallResult {
	if isError {
		var meta jObj
		msg, _ := value.(string)
		if err, ok := value.(error); msg == "" && ok && err != nil {
			msg = err.Error()
			if f, ok := failure.As(err); ok && f != nil {
				meta = jObj{"failure": f.Wire(func(s string) string { return store.RedactAuditText(s, diagnostics.Credentials{}, nil) })}
			}
		}
		return ToolCallResult{Meta: meta, Content: []TextContent{{Type: "text", Text: cmp.Or(msg, "SAP Worktrees operation failed.")}}, IsError: true}
	}
	raw, err := marshalJSON(value, false)
	if err != nil {
		return ToolCallResult{Content: []TextContent{{Type: "text", Text: fmt.Sprintf("Failed to serialize SAP MCP response: %v", err)}}, IsError: true}
	}
	text := string(raw)
	if len(raw) > StructuredContentLimitBytes {
		return ToolCallResult{Content: []TextContent{{Type: "text", Text: text}}, StructuredContent: &TruncatedStructuredContent{true, TruncationReasonStructuredContentLimit, tool, len(raw), StructuredContentLimitBytes, ExtractSpillMetadata(tool, nil, value, countLines(text)), BuildSpillPreviewText(text, DefaultPreviewMaxChars, DefaultPreviewMaxLines), fmt.Sprintf("Structured content truncated (%d > %d bytes). Read full JSON from content[0].text.", len(raw), StructuredContentLimitBytes)}}
	}
	tr := bytes.TrimSpace(raw)
	return ToolCallResult{Content: []TextContent{{Type: "text", Text: text}}, StructuredContent: pick[any](len(tr) > 0 && tr[0] == '{', value, jObj{"data": value})}
}

func NewDispatcher(cfg DispatcherConfig) *Dispatcher {
	cfg.ServerName, cfg.ServerVersion, cfg.Instructions = cmp.Or(trim(cfg.ServerName), DefaultServerName), cmp.Or(trim(cfg.ServerVersion), DefaultServerVersion), cmp.Or(cfg.Instructions, DefaultInstructions)
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	cat := cfg.SkillsCatalog
	if cat == nil {
		cat, _ = ResolveSkillsCatalog(cfg.SkillsDir)
	}
	return &Dispatcher{cfg, newTaskManager(cfg.TaskOptions, cfg.Now, cfg.OnNotification), cat, NewApprovalTokenManager(30*time.Minute, cfg.Now), NewApprovalTokenManager(codeexec.DefaultGrantTTL, cfg.Now), initCodeExecManager(cfg)}
}
func (d *Dispatcher) Close() {
	if d != nil && d.tasks != nil {
		d.tasks.Close()
	}
}
func (d *Dispatcher) SkillsCatalog() *SkillsCatalog { return derefOr(d, Dispatcher{}).skills }
func (d *Dispatcher) ApprovalTokens() *ApprovalTokenManager {
	return derefOr(d, Dispatcher{}).approvals
}
func scopeWorkspaceID(s *Scope) string { return trim(derefOr(s, Scope{}).WorkspaceID) }
func nestedMapVal(m jObj, key string) (any, bool) {
	for _, cur := range [3]jObj{m, mapOf(m["args"]), mapOf(m["arguments"])} {
		if v := cur[key]; v != nil {
			return v, true
		}
	}
	return nil, false
}
func appendUniqueTools(base, extra []protocol.McpToolDescriptor, allow func(protocol.McpToolDescriptor) bool) []protocol.McpToolDescriptor {
	seen, out := make(map[string]bool, len(base)+len(extra)), slices.Clone(base)
	for _, t := range base {
		seen[t.Name] = true
	}
	for _, def := range extra {
		if def.Name != "" && !seen[def.Name] && (allow == nil || allow(def)) {
			seen[def.Name], out = true, append(out, def)
		}
	}
	return out
}
func agentOperationFor(tool string, in jObj) string {
	if _, policyOp, _, ok := ResolvePassthroughRoute(tool, in); ok && policyOp != "" {
		return policyOp
	}
	switch tool {
	case "sap_operation_read":
		return cmp.Or(stringFromMap(in, "name"), tool)
	case "sap_atc":
		return pick(stringFromMap(in, "action") == "variants", "sap_atc_variants", "sap_atc_check")
	case "sap_transports":
		return cmp.Or(map[string]string{"inspect": "sap_inspect_transport", "import_history": "sap_transport_import_history"}[stringFromMap(in, "action")], "sap_search_transports")
	case ToolDatasetTransform:
		return pick(stringFromMap(in, "mode") == "compose", "sap_dataset_compose", "sap_dataset_query")
	}
	return tool
}
func agentAuditKind(tool, op string, dryRun bool) string {
	switch {
	case dryRun:
		return "dry_run"
	case tool == ToolUIConfirmCodeExecute:
		return "confirm"
	case tool == ToolUIDismissCodeExecute:
		return "dismiss"
	case isSandboxExecuteTool(tool) || policy.IsSandboxExecuteOperation(op) || IsCodeExecTool(tool):
		return "execute"
	case tool == "sap_bind_system":
		return "binding"
	case tool == "sap_bind_transport":
		return "cts"
	case tool == "sap_check" || policy.OperationPolicyCategory(op, policy.CategoryOptions{}) == policy.CategoryDryRun:
		return "preflight"
	}
	return "read"
}
func agentTargetFor(tool string, in jObj, result any) *store.AuditTarget {
	if rm := mapOf(toGenericValue(result)); rm != nil {
		for _, m := range [2]jObj{mapOf(rm["target"]), mapOf(mapOf(rm["summary"])["target"])} {
			if t := (store.AuditTarget{Type: stringFromMap(m, "type"), Name: stringFromMap(m, "name"), Method: stringFromMap(m, "method"), PackageName: stringFromMap(m, "packageName"), Transport: stringFromMap(m, "transport")}); t != (store.AuditTarget{}) {
				return &t
			}
		}
	}
	for _, sp := range [][3]string{{"table", "TABL", ""}, {"className", "CLAS", "methodName"}, {"functionName", "FUNC", ""}, {"roleName", "ROLE", ""}, {"spotName", "ENHS", ""}, {"enhancementName", "ENHO", ""}, {"packageName", "DEVC", ""}, {"package", "DEVC", ""}} {
		if v := upperNonEmpty(stringFromMap(in, sp[0])); v != "" {
			return &store.AuditTarget{Type: sp[1], Name: v, Method: upperNonEmpty(stringFromMap(in, sp[2]))}
		}
	}
	if steps, ok := toAnySlice(in["steps"]); tool == "sap_sandbox_call" && ok && len(steps) > 0 {
		s0 := mapOf(steps[0])
		if cls, meth := upperNonEmpty(stringFromMap(s0, "className")), upperNonEmpty(stringFromMap(s0, "methodName")); cls != "" || meth != "" {
			return &store.AuditTarget{Type: pick(cls != "", "CLAS", ""), Name: cls, Method: meth}
		}
	}
	if u := upperNonEmpty(stringFromMap(in, "userName"), stringFromMap(in, "username"), stringFromMap(in, "user")); u != "" && (tool == "sap_roles" || tool == "sap_dumps" || tool == "sap_read_change_documents") {
		return &store.AuditTarget{Type: "USER", Name: u}
	}
	if n := upperNonEmpty(stringFromMap(in, "objectName"), pick(tool != "sap_operation_read", stringFromMap(in, "name"), ""), stringFromMap(mapOf(in["arguments"]), "name")); n != "" {
		return &store.AuditTarget{Type: upperNonEmpty(stringFromMap(in, "objectType"), stringFromMap(in, "type"), stringFromMap(mapOf(in["arguments"]), "type")), Name: n, Method: upperNonEmpty(stringFromMap(in, "method"))}
	}
	if tr := upperNonEmpty(stringFromMap(in, "transport"), stringFromMap(in, "trkorr")); tr != "" {
		return &store.AuditTarget{Transport: tr}
	}
	return nil
}

func mcpFailure(code, msg string, r failure.RetryPolicy) *failure.Failure {
	return failure.New(code, "mcp", failure.EffectNone, r, msg)
}
func asCoreFailure(f *failure.Failure, target any) bool {
	if t, ok := target.(**failure.Failure); ok && f != nil {
		*t = f
		return true
	}
	return false
}
func (e mcpCodedError) Error() string                 { return e.message }
func (e mcpCodedError) SAPErrorCode() string          { return e.code }
func (e mcpCodedError) CoreFailure() *failure.Failure { return mcpFailure(e.code, e.message, e.retry) }
func (e mcpCodedError) As(t any) bool                 { return asCoreFailure(e.CoreFailure(), t) }
func (e mcpCodedError) Is(t error) bool               { return e.CoreFailure().Is(t) }
func isWriteToolForProfileOverride(tool string) bool {
	_, ex := extraWriteOverride[tool]
	return !IsReadOnlyTool(tool) || isSandboxExecuteTool(tool) || ex
}

func (d *Dispatcher) CallAgent(ctx context.Context, scope *Scope, tool string, input jObj) (any, error) {
	started, sc := d.cfg.Now(), derefOr(scope, Scope{})
	if _, inv := cacheInvalidateTools[tool]; (inv || (tool == "sap_format" && boolFromMap(input, "write"))) && d.cfg.OnCacheInvalidate != nil && scope != nil {
		defer d.cfg.OnCacheInvalidate(sc.WorkspaceID, sc.WorktreeRoot)
	}
	dryRun, op, write := boolFromMap(input, "dryRun") && SupportsDryRun(tool), agentOperationFor(tool, input), tool == "sap_format" && boolFromMap(input, "write")
	kind, decision, isSandboxExec := agentAuditKind(tool, op, dryRun), policy.DecisionAllow, isSandboxExecuteTool(tool) || policy.IsSandboxExecuteOperation(op)
	profile, env, sanitize := sc.Profile, policy.Environment(""), store.SanitizeOptions{Credentials: sc.Credentials, ExtraSecrets: sc.ExtraSecrets}
	if profile != nil {
		env = policy.ResolveSapEnvironment(profile)
	}
	actor, auditMeta := pick(IsCodeExecUIActionTool(tool), "user", "agent"), pick(IsCodeExecUIActionTool(tool), jObj{"source": "native_hitl_card"}, pick(isSandboxExec, jObj{"commit": boolFromMap(input, "commit")}, nil))
	recordAudit := func(res any, dec, outcome, errEnv, errCode, errMsg string) {
		if d.cfg.Audit == nil {
			return
		}
		var cts *store.AuditCTSReceipt
		if rm := mapOf(toGenericValue(res)); rm != nil {
			if tr := cmp.Or(stringFromMap(rm, "number"), stringFromMap(rm, "transport"), stringFromMap(mapOf(rm["summary"]), "transport")); tr != "" {
				cts = &store.AuditCTSReceipt{Transport: tr, Task: stringFromMap(rm, "task"), Status: stringFromMap(rm, "status")}
			}
		}
		d.cfg.Audit.Record(ctx, store.AuditEventDraft{Actor: actor, Kind: kind, DryRun: dryRun, ThreadID: sc.ThreadID, WorktreeID: sc.WorkspaceID, Profile: profile, Env: errEnv, Tool: tool, Operation: op, Target: agentTargetFor(tool, input, res), CTSReceipt: cts, Decision: dec, Outcome: outcome, DurationMs: float64(d.cfg.Now().Sub(started).Milliseconds()), ErrorCode: errCode, ErrorMessage: errMsg, Metadata: auditMeta}, sanitize)
	}
	fail := func(err error, denied bool) (any, error) {
		if denied {
			decision = policy.DecisionDeny
		}
		outcome, errCode, errEnv, errDec := "error", "", env, decision
		var de *policy.PolicyDeniedError
		if errors.As(err, &de) {
			errCode, errEnv, errDec = de.SAPCode, cmp.Or(de.Env, errEnv), cmp.Or(de.PolicyDecision, errDec)
			if _, ok := deniedPolicySAPCodes[de.SAPCode]; ok {
				outcome = "denied"
			}
		} else if f, ok := failure.As(err); ok && f != nil && f.Code != "" {
			errCode = f.Code
		} else if ce, ok := err.(codedError); ok {
			errCode = ce.SAPErrorCode()
		}
		recordAudit(nil, string(errDec), outcome, string(errEnv), errCode, err.Error())
		return nil, err
	}
	_, hasPO := nestedMapVal(input, "profileId")
	switch {
	case !IsKnownTool(tool) && !IsCodeExecTool(tool):
		return fail(errors.New("Unknown SAP Worktrees MCP tool."), false)
	case isSandboxExec && boolFromMap(input, "commit"):
		return fail(mcpCodedError{"SANDBOX_COMMIT_UNSUPPORTED", "SANDBOX_COMMIT_UNSUPPORTED: Запись в песочницу (commit: true) не поддерживается. Используйте commit: false или sap_pr_commit.", failure.RetryNone}, true)
	case hasPO && tool != "sap_bind_system" && isWriteToolForProfileOverride(tool):
		return fail(mcpCodedError{"PROFILE_OVERRIDE_FORBIDDEN", fmt.Sprintf("PROFILE_OVERRIDE_FORBIDDEN: Переключение profileId запрещено для %s.", tool), failure.RetryAfterUserAction}, true)
	}
	if rawPID := trim(stringFromMap(input, "profileId")); rawPID != "" && tool != "sap_bind_system" {
		auditMeta = pick(auditMeta == nil, jObj{}, auditMeta)
		auditMeta["profileId"] = rawPID
		if profile != nil && trim(profile.ID) != "" && trim(profile.ID) != rawPID {
			auditMeta["crossSystem"] = true
		}
		if resv, ok := d.cfg.Backend.(ReadProfileResolver); ok && resv != nil {
			effProf, effCreds, rErr := resv.ResolveReadProfile(ctx, scope, rawPID, tool)
			if rErr != nil {
				return fail(rErr, false)
			}
			if effProf != nil {
				profile, env, sanitize.Credentials = effProf, policy.ResolveSapEnvironment(effProf), effCreds
			}
		}
	}
	rawTargetAny, _ := nestedMapVal(input, "targetEnv")
	rawTargetEnv, _ := rawTargetAny.(string)
	isMutating := policy.IsMutationOrWriteOperation(op) || policy.IsMutationOrWriteOperation(tool) || isSandboxExec
	isWriteOrMut, evalProfile, normTargetEnv := !dryRun && isMutating, profile, policy.Environment("")
	if rawTargetEnv != "" {
		var ok bool
		if normTargetEnv, ok = policy.NormalizeEnvironment(rawTargetEnv); !ok {
			return fail(&policy.PolicyDeniedError{Message: fmt.Sprintf("Неизвестный целевой контур %q. Допустимы: DEV, DEV_DATA, SAND, TEST, PRD. [%s]", rawTargetEnv, policy.CodeLandscapeEnvMissing), SAPCode: policy.CodeLandscapeEnvMissing, PolicyDecision: policy.DecisionDeny}, false)
		}
		env, isWriteOrMut = normTargetEnv, isWriteOrMut || (normTargetEnv == policy.EnvDevData && isMutating)
		if isWriteOrMut {
			if err := policy.AssertLandscapeWriteAllowed(normTargetEnv, op); err != nil {
				return fail(err, true)
			}
		}
		cp := derefOr(profile, policy.ProfileInfo{})
		cp.Env, cp.Environment, cp.Tier = string(normTargetEnv), string(normTargetEnv), string(normTargetEnv)
		evalProfile = &cp
	}
	if tool == "sap_run_unit_tests" || op == "sap_run_unit_tests" {
		if err := d.guardUnitTestPolicy(ctx, scope, profile, rawTargetEnv); err != nil {
			return fail(err, true)
		}
	}
	if _, skip := skipPolicyTools[tool]; (sc.WorkspaceID != "" || isSandboxExec) && !skip && !IsCodeExecTool(tool) {
		if isSandboxExec && (evalProfile == nil || policy.ResolveSapEnvironment(evalProfile) == policy.EnvUnknown) {
			eval := policy.Evaluation{Env: policy.EnvUnknown, Category: policy.CategoryRead, Decision: policy.DecisionDeny, WriteDecision: policy.DecisionDeny, Operation: op}
			decision, env = eval.Decision, eval.Env
			return fail(policy.NewPolicyDeniedError(eval, fmt.Sprintf("Операция %s доступна только при привязанном DEV-профиле SAP. [%s]", op, policy.CodeLandscapeEnvUnknown)), false)
		}
		eval := policy.EvaluateEnvPolicy(policy.DefaultEnvPolicy(), policy.EvalInput{Profile: evalProfile, Operation: op, DryRun: dryRun, Write: write})
		decision, env = eval.Decision, cmp.Or(normTargetEnv, eval.Env)
		if err := policy.AssertEnvPolicyAllowed(eval, policy.AssertOptions{}); err != nil {
			return fail(err, false)
		}
		if isWriteOrMut {
			if err := policy.AssertLandscapeWriteAllowed(eval.Env, op); err != nil {
				return fail(err, true)
			}
		}
	}
	var result any
	var err error
	if IsCodeExecTool(tool) {
		result, err = d.callCodeExecTool(ctx, scope, tool, input)
	} else if d.cfg.Backend == nil {
		err = errors.New("SAP Worktrees backend is not configured.")
	} else {
		result, err = d.cfg.Backend.CallTool(ctx, scope, tool, input)
	}
	if err != nil {
		return fail(err, false)
	}
	dec := string(decision)
	if dryRun {
		dec = cmp.Or(stringFromMap(mapOf(toGenericValue(result)), "policyDecision"), dec)
	}
	recordAudit(result, dec, pick(dryRun, "dry_run", "ok"), string(env), "", "")
	return result, nil
}

func marshalRPC(id json.RawMessage, result any, rpcErr *protocol.RPCError) json.RawMessage {
	if rpcErr != nil && len(bytes.TrimSpace(id)) == 0 {
		id = json.RawMessage("null")
	}
	raw, _ := marshalJSON(jsonRPCResponse{protocol.JSONRPCVersion, id, result, rpcErr}, false)
	return raw
}
func rpcErrFrame(id json.RawMessage, code int, msg string, data any) json.RawMessage {
	return marshalRPC(id, nil, &protocol.RPCError{Code: code, Message: msg, Data: data})
}
func parseRPCRequest(raw []byte) (jsonRPCRequest, bool, json.RawMessage) {
	var req jsonRPCRequest
	if json.Unmarshal(raw, &req) != nil {
		return req, false, rpcErrFrame(nil, protocol.CodeParseError, "Parse error", nil)
	}
	tr := bytes.TrimSpace(req.ID)
	idPresent, idValid := len(tr) > 0, true
	if idPresent {
		var idVal any
		dec := json.NewDecoder(bytes.NewReader(tr))
		dec.UseNumber()
		if dec.Decode(&idVal) != nil {
			idValid = false
		} else if _, isStr := idVal.(string); !isStr {
			n, isNum := idVal.(json.Number)
			_, okInt := toSafeInt64(n)
			idValid = isNum && okInt
		}
	}
	if req.JSONRPC != protocol.JSONRPCVersion || req.Method == "" || !idValid {
		return req, false, rpcErrFrame(nil, protocol.CodeInvalidRequest, "Invalid request", nil)
	}
	return req, idPresent, nil
}
func marshalBoundedResultResponse(id json.RawMessage, res ToolCallResult) json.RawMessage {
	raw, err := marshalJSON(jsonRPCResponse{protocol.JSONRPCVersion, id, res, nil}, false)
	if err != nil {
		return rpcErrFrame(id, protocol.CodeInternalError, err.Error(), nil)
	}
	if len(raw)+1 > MaxFrameBytes && !res.IsError && res.StructuredContent != nil {
		pb, tool := 0, ""
		if len(res.Content) > 0 {
			pb = len(res.Content[0].Text)
		}
		if ex, ok := res.StructuredContent.(*TruncatedStructuredContent); ok && ex != nil {
			tool, pb = ex.Tool, max(pb, ex.PayloadBytes)
		}
		res.StructuredContent = &TruncatedStructuredContent{true, TruncationReasonFrameSizeLimit, tool, pb, MaxFrameBytes, nil, "", "Structured content compacted for MCP frame limit. Read full JSON from content[0].text."}
		raw = marshalRPC(id, res, nil)
	}
	if len(raw)+1 > MaxFrameBytes {
		raw = marshalRPC(id, ToolCallResult{Content: []TextContent{{Type: "text", Text: "SAP response exceeds the MCP size limit."}}, IsError: true}, nil)
	}
	return pick(len(raw)+1 > MaxFrameBytes, rpcErrFrame(id, -32000, "Response exceeds size limit", nil), raw)
}
func (d *Dispatcher) callPipeline() ToolCallFunc {
	if d.cfg.DisableSpill {
		return d.CallAgent
	}
	opts := derefOr(d.cfg.SpillOptions, SpillMiddlewareOptions{})
	if opts.Now == nil {
		opts.Now = d.cfg.Now
	}
	return WithContextSpilling(d.CallAgent, opts)
}
func (d *Dispatcher) requestBudget(ctx context.Context, scope *Scope) time.Duration {
	t := 15 * time.Second
	if d.cfg.TimeoutFunc != nil {
		t = posOr(d.cfg.TimeoutFunc(ctx, scope), t)
	}
	return max(t*4+15*time.Second, 125*time.Second)
}
func parseOptionalParams[T any](raw json.RawMessage) (T, bool) {
	var out T
	return out, len(bytes.TrimSpace(raw)) == 0 || json.Unmarshal(raw, &out) == nil
}
func parseTaskCallOption(raw json.RawMessage) (bool, *int64, error) {
	t := bytes.TrimSpace(raw)
	if len(t) == 0 || bytes.Equal(t, []byte("null")) {
		return false, nil, nil
	}
	obj, ok := decodeJSONObject(t)
	if !ok {
		return true, nil, errors.New("Invalid task parameter: expected JSON object")
	}
	if rawTTL := obj["ttl"]; rawTTL != nil {
		if n, ok := toSafeInt64(rawTTL); ok && n > 0 {
			return true, &n, nil
		}
		return true, nil, errors.New("Invalid task.ttl: expected a positive integer (milliseconds)")
	}
	return true, nil, nil
}
func (d *Dispatcher) HandleRequest(ctx context.Context, identity protocol.McpIdentity, rawMsg json.RawMessage) (json.RawMessage, error) {
	return d.handleRequestWithProfile(ctx, identity, rawMsg, "")
}
func (d *Dispatcher) handleRequestWithProfile(ctx context.Context, identity protocol.McpIdentity, rawMsg json.RawMessage, profileOverride RoleProfile) (json.RawMessage, error) {
	req, idPresent, errFrame := parseRPCRequest(rawMsg)
	if errFrame != nil || !idPresent {
		return errFrame, nil
	}
	params, paramsOK := parseOptionalParams[commonRPCParams](req.Params)
	bad := func(msg string) (json.RawMessage, error) {
		return rpcErrFrame(req.ID, protocol.CodeInvalidParams, msg, nil), nil
	}
	reply := func(res any, err error) (json.RawMessage, error) {
		if err != nil {
			return bad(err.Error())
		}
		return marshalRPC(req.ID, res, nil), nil
	}
	tm := cmp.Or(ctxVal[*taskManager](ctx, sessionTasksKey), d.tasks)
	switch req.Method {
	case "initialize":
		return marshalRPC(req.ID, jObj{
			"protocolVersion": pick(slices.Contains(SupportedProtocolVersions, params.ProtocolVersion), params.ProtocolVersion, DefaultProtocolVersion),
			"capabilities":    jObj{"tools": jObj{}, "resources": jObj{"listChanged": false}, "tasks": jObj{"list": jObj{}, "cancel": jObj{}, "requests": jObj{"tools": jObj{"call": jObj{}}}}},
			"serverInfo":      jObj{"name": d.cfg.ServerName, "version": d.cfg.ServerVersion}, "instructions": d.cfg.Instructions,
		}, nil), nil
	case "ping":
		return marshalRPC(req.ID, jObj{}, nil), nil
	case "resources/templates/list":
		return marshalRPC(req.ID, jObj{"resourceTemplates": []ResourceTemplateDescriptor{
			{SkillsURIScheme + "/{slug}", "takt-skill", "Primary SKILL.md guide for a Takt workflow skill.", "text/markdown"},
			{SkillsURIScheme + "/{slug}/{path}", "takt-skill-file", "Supporting reference or asset file belonging to a Takt workflow skill.", "text/markdown"},
		}}, nil), nil
	case "resources/list":
		if !paramsOK {
			return bad("Invalid params")
		}
		items, next, err := paginateSlice(derefOr(d.skills, SkillsCatalog{}).resources, params.Cursor, 100)
		m := jObj{"resources": items}
		if next != "" {
			m["nextCursor"] = next
		}
		return reply(m, err)
	case "resources/read":
		if u := trim(params.URI); !paramsOK || u == "" {
			return bad("Invalid params: uri is required")
		} else if res, err := d.skills.ReadResource(u); errors.Is(err, ErrResourceNotFound) {
			return rpcErrFrame(req.ID, CodeResourceNotFound, fmt.Sprintf("Resource not found: %s", params.URI), jObj{"uri": params.URI}), nil
		} else {
			return reply(res, err)
		}
	case "tasks/list", "tasks/get", "tasks/cancel", "tasks/result":
		tid := trim(params.TaskID)
		if !paramsOK || (req.Method != "tasks/list" && tid == "") {
			return bad("Invalid params")
		}
		if tm == nil {
			return pick(req.Method == "tasks/list", marshalRPC(req.ID, ListTasksResult{Tasks: []Task{}}, nil), rpcErrFrame(req.ID, protocol.CodeInvalidParams, ErrTaskNotFound.Error(), nil)), nil
		}
		res, rpcErr, err := tm.taskRPC(ctx, req.Method, tid, params.Cursor)
		if err != nil {
			return bad(err.Error())
		}
		if rpcErr != nil {
			return marshalRPC(req.ID, nil, rpcErr), nil
		}
		if tcr, ok := res.(*ToolCallResult); ok {
			return marshalBoundedResultResponse(req.ID, *tcr), nil
		}
		return marshalRPC(req.ID, res, nil), nil
	}
	var scope *Scope
	if d.cfg.Backend != nil && identity.WorktreeRoot != "" {
		sCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		opened, err := d.cfg.Backend.OpenScope(sCtx, identity)
		cancel()
		if err != nil && req.Method == "tools/call" {
			return marshalBoundedResultResponse(req.ID, FormatResult(err, true)), nil
		}
		scope = opened
	}
	if scope == nil && identity.WorktreeRoot != "" {
		scope = &Scope{WorktreeRoot: identity.WorktreeRoot, ThreadID: identity.ThreadId}
	}
	rawProf := cmp.Or(profileOverride, d.cfg.RoleProfile)
	if profileOverride == "" && d.cfg.RoleProfileFunc != nil {
		var err error
		if rawProf, err = d.cfg.RoleProfileFunc(ctx, scope); err != nil {
			return bad(err.Error())
		}
	}
	activeProfile, err := NormalizeRoleProfile(string(rawProf))
	if err != nil {
		return bad(err.Error())
	}
	if req.Method == "tools/list" {
		tools, err := ListTools(activeProfile)
		if err != nil {
			return bad(err.Error())
		}
		return marshalRPC(req.ID, jObj{"tools": d.appendCodeExecTools(ctx, scope, activeProfile, d.appendDynamicTools(ctx, scope, activeProfile, tools))}, nil), nil
	}
	if req.Method != "tools/call" {
		return rpcErrFrame(req.ID, protocol.CodeMethodNotFound, "Method not found", nil), nil
	}
	args, okArgs := jObj{}, paramsOK
	if tr := bytes.TrimSpace(params.Arguments); okArgs && len(tr) > 0 {
		args, okArgs = decodeJSONObject(tr)
	}
	if !okArgs {
		return bad("Unknown tool or invalid arguments")
	}
	toolName := params.Name
	if !IsKnownTool(toolName) && !IsCodeExecTool(toolName) {
		return bad(fmt.Sprintf("Unknown tool %q", toolName))
	}
	if _, hasPO := nestedMapVal(args, "profileId"); hasPO && toolName != "sap_bind_system" && isWriteToolForProfileOverride(toolName) {
		callCtx, cancel := context.WithTimeout(ctx, d.requestBudget(ctx, scope))
		defer cancel()
		if _, callErr := d.CallAgent(callCtx, scope, toolName, args); callErr != nil {
			return marshalBoundedResultResponse(req.ID, FormatResultForTool(toolName, callErr, true)), nil
		}
	}
	args = NormalizeToolArgs(toolName, args)
	if valErr := pick(IsCodeExecTool(toolName), validateCodeExecArgs, ValidateToolArgs)(toolName, args); valErr != nil {
		return bad(valErr.Error())
	}
	if !(IsCodeExecTool(toolName) && isCodeExecToolAllowedInProfile(toolName, activeProfile)) && !IsToolAllowedInProfile(toolName, activeProfile) {
		return bad(fmt.Sprintf("Tool %s is not available in the %s MCP profile", toolName, activeProfile))
	}
	taskReq, reqTTL, taskErr := parseTaskCallOption(params.Task)
	if taskErr != nil {
		return bad(taskErr.Error())
	}
	if taskReq {
		if !SupportsBackgroundTask(toolName) {
			return bad(fmt.Sprintf("Tool %s does not support background task execution", toolName))
		}
		if tm == nil {
			return rpcErrFrame(req.ID, protocol.CodeInternalError, "Background tasks are not available", nil), nil
		}
		invoke := d.callPipeline()
		task, startErr := tm.startTask(toolName, reqTTL, d.requestBudget(ctx, scope), params.Meta["progressToken"], func(taskCtx context.Context) (any, error) { return invoke(taskCtx, scope, toolName, args) })
		if startErr != nil {
			return rpcErrFrame(req.ID, pick(errors.Is(startErr, ErrTooManyTasks), -32000, protocol.CodeInvalidParams), startErr.Error(), nil), nil
		}
		return marshalRPC(req.ID, CreateTaskResult{Task: task}, nil), nil
	}
	callCtx, cancel := context.WithTimeout(ctx, d.requestBudget(ctx, scope))
	defer cancel()
	val, callErr := d.callPipeline()(callCtx, scope, toolName, args)
	if callErr != nil {
		return marshalBoundedResultResponse(req.ID, FormatResultForTool(toolName, callErr, true)), nil
	}
	res := FormatResultForTool(toolName, val, false)
	d.enrichCodeExecMeta(scope, toolName, val, &res)
	return marshalBoundedResultResponse(req.ID, res), nil
}
func (d *Dispatcher) appendDynamicTools(ctx context.Context, scope *Scope, p RoleProfile, base []protocol.McpToolDescriptor) []protocol.McpToolDescriptor {
	lister, ok := d.cfg.Backend.(DynamicToolLister)
	if !ok || lister == nil {
		return base
	}
	listCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	return appendUniqueTools(base, lister.ListDynamicTools(listCtx, scope), func(def protocol.McpToolDescriptor) bool {
		if !IsToolAllowedInProfile(def.Name, p) {
			return false
		}
		if !isSandboxExecuteTool(def.Name) && !policy.IsSandboxExecuteOperation(def.Name) {
			return true
		}
		return scope != nil && scope.Profile != nil && policy.ResolveSapEnvironment(scope.Profile) == policy.EnvDEV && policy.EvaluateEnvPolicy(policy.DefaultEnvPolicy(), policy.EvalInput{Profile: scope.Profile, Operation: "sap_call_abap"}).Decision == policy.DecisionAllow
	})
}
func (d *Dispatcher) ServeStdio(ctx context.Context, worktreeRoot string, profile RoleProfile, r io.Reader, w io.Writer) error {
	var normProf RoleProfile
	if profile != "" {
		var err error
		if normProf, err = NormalizeRoleProfile(string(profile)); err != nil {
			return err
		}
	}
	identity, initialized, inflight := protocol.McpIdentity{WorktreeRoot: worktreeRoot}, false, map[string]context.CancelFunc{}
	var writeMu, stateMu sync.Mutex
	var wg sync.WaitGroup
	writeFrame := func(raw json.RawMessage) {
		if len(raw) > 0 {
			writeMu.Lock()
			_, _ = w.Write(append(raw, '\n'))
			writeMu.Unlock()
		}
	}
	sessionCtx, cancelSession := context.WithCancel(ctx)
	sessionTasks := newTaskManager(d.cfg.TaskOptions, d.cfg.Now, writeFrame)
	stopTaskCancel := context.AfterFunc(sessionCtx, sessionTasks.Close)
	defer func() { stopTaskCancel(); sessionTasks.Close(); cancelSession() }()
	reader := bufio.NewReaderSize(r, 64*1024)
	for {
		line, oversized, err := readBoundedLine(reader, MaxFrameBytes)
		if oversized {
			writeFrame(rpcErrFrame(nil, protocol.CodeInvalidRequest, "Request exceeds maximum size", nil))
			if err != nil {
				break
			}
			continue
		}
		if err != nil && !errors.Is(err, io.EOF) {
			wg.Wait()
			return err
		}
		if tr := bytes.TrimSpace(line); len(tr) > 0 {
			peek, idPresent, errFrame := parseRPCRequest(tr)
			switch {
			case errFrame != nil:
				writeFrame(errFrame)
			case !idPresent:
				if peek.Method == "notifications/cancelled" {
					if cp, ok := parseOptionalParams[struct {
						RequestID json.RawMessage `json:"requestId"`
					}](peek.Params); ok {
						stateMu.Lock()
						if fn := inflight[string(bytes.TrimSpace(cp.RequestID))]; fn != nil {
							fn()
						}
						stateMu.Unlock()
					}
				}
			case peek.Method == "initialize" || peek.Method == "ping":
				resp, _ := d.handleRequestWithProfile(sessionCtx, identity, tr, normProf)
				if peek.Method == "initialize" {
					stateMu.Lock()
					initialized = true
					stateMu.Unlock()
				}
				writeFrame(resp)
			default:
				idKey := string(bytes.TrimSpace(peek.ID))
				reqCtx, reqCancel := context.WithCancel(withCtx(sessionCtx, sessionTasksKey, sessionTasks))
				stateMu.Lock()
				isInit, busy := initialized, len(inflight) >= 8 || inflight[idKey] != nil
				if isInit && !busy {
					inflight[idKey] = reqCancel
				}
				stateMu.Unlock()
				if !isInit || busy {
					reqCancel()
					writeFrame(rpcErrFrame(peek.ID, pick(!isInit, -32002, -32000), pick(!isInit, "Server is not initialized", "Too many or duplicate active requests"), nil))
				} else {
					msgCopy := append([]byte(nil), tr...)
					wg.Add(1)
					go func() {
						defer func() { reqCancel(); stateMu.Lock(); delete(inflight, idKey); stateMu.Unlock(); wg.Done() }()
						resp, _ := d.handleRequestWithProfile(reqCtx, identity, msgCopy, normProf)
						writeFrame(resp)
					}()
				}
			}
		}
		if errors.Is(err, io.EOF) {
			break
		}
	}
	wg.Wait()
	return nil
}
func readBoundedLine(r *bufio.Reader, maxBytes int) ([]byte, bool, error) {
	var buf []byte
	oversized := false
	for {
		chunk, err := r.ReadSlice('\n')
		if !oversized {
			if len(buf)+len(chunk) > maxBytes {
				oversized, buf = true, nil
			} else {
				buf = append(buf, chunk...)
			}
		}
		if !errors.Is(err, bufio.ErrBufferFull) {
			return buf, oversized, err
		}
	}
}
