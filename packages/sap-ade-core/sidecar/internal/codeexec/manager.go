package codeexec

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/domain/policy"
)

type (
	Executor interface {
		ExecuteCall(context.Context, BridgeCallRequest) (*BridgeCallResponse, error)
	}
	ETagResolver interface {
		ResolveTargetETags(context.Context, Request) (map[string]string, error)
	}
	ManagerOptions struct {
		Clock                  Clock
		Executor               Executor
		ETagResolver           ETagResolver
		GrantTTL, AllowanceTTL time.Duration
	}
	ConfirmOptions struct {
		ExecutionID, EffectiveCodeDigest          string
		AcknowledgeDbCommit, GrantObjectAllowance bool
		AllowanceTTL                              time.Duration
	}
	Manager struct {
		clock        Clock
		executor     Executor
		etagResolver ETagResolver
		grantTTL     time.Duration
		allowances   *AllowanceStore
		mu           sync.Mutex
		plans        map[string]*Plan
		activeTotal  int
		activeScope  map[string]int
	}
)

func NewManager(opts ManagerOptions) *Manager {
	return &Manager{clock: opts.Clock, executor: opts.Executor, etagResolver: opts.ETagResolver, grantTTL: cmp.Or(max(0, opts.GrantTTL), DefaultGrantTTL), allowances: NewAllowanceStore(opts.Clock, min(cmp.Or(max(0, opts.AllowanceTTL), DefaultAllowanceTTL), DefaultAllowanceTTL)), plans: map[string]*Plan{}, activeScope: map[string]int{}}
}
func (m *Manager) Allowances() *AllowanceStore {
	if m == nil {
		return nil
	}
	return m.allowances
}
func (m *Manager) Propose(ctx context.Context, req Request) (*ProposeOutcome, error) {
	norm := NormalizeRequest(req)
	norm.Env = resolveRequestEnv(norm)
	objKey := CanonicalObjectKey(norm)
	_, hasAllow := m.allowances.Check(AllowanceScope{trim(norm.WorkspaceID), trim(norm.ThreadID), trim(norm.ProfileID), hashPrincipal(norm.Principal)}, objKey, norm.Commit, norm.HasUnsafeAST)
	eval := policy.EvaluateCodeExecPolicy(policy.CodeExecEvalInput{Env: norm.Env, Profile: norm.Profile, Mode: norm.Mode, Commit: norm.Commit, DryRun: norm.DryRun, HasValidAllowance: hasAllow, HasUnsafeAST: norm.HasUnsafeAST, ProfilePolicy: norm.ProfilePolicy})
	if eval.Decision == policy.DecisionDeny {
		return nil, policy.AssertCodeExecAllowed(eval, false, false)
	}
	if err := ValidateCallRequest(norm); err != nil {
		return nil, err
	}
	if m.etagResolver != nil {
		etags, err := m.etagResolver.ResolveTargetETags(ctx, norm)
		if err != nil {
			return nil, err
		}
		norm = applyTargetETags(norm, etags)
	}
	digest := ComputeEffectiveCodeDigest(norm, norm.DestinationDigest, hashPrincipal(norm.Principal))
	preflight := map[string]any{"mode": string(norm.Mode), "env": string(eval.Env), "commit": norm.Commit, "enforceRollback": eval.EnforceRollback, "requireCommitAck": eval.RequireCommitAck, "allowanceEligible": eval.AllowanceEligible, "allowanceMatched": eval.AllowanceUsed, "objectKey": objKey, "digest": digest, "bridgeContract": Phase1ABridgeContract()}
	if norm.DryRun {
		return &ProposeOutcome{State: "dry_run", Preflight: preflight}, nil
	}
	now, risk, fastPath := clockNow(m.clock), "readonly_rollback", eval.Decision == policy.DecisionAllow && eval.AllowanceUsed && !norm.Commit
	if norm.Commit {
		risk = "mutating_db_commit"
	}
	plan := &Plan{uuid.NewString(), PlanStatePendingApproval, 1, digest, objKey, eval.Env, trim(norm.ProfileID), trim(norm.ProfileLabel), norm.Mode, norm.Commit, eval.EnforceRollback, eval.RequireCommitAck, eval.AllowanceEligible, risk, norm.Purpose, ExtractTargets(norm), now, now.Add(m.grantTTL), norm}
	if fastPath {
		plan.State, plan.Version = PlanStateRunning, 2
	}
	m.mu.Lock()
	for _, p := range m.plans {
		if p.State == PlanStatePendingApproval && !now.Before(p.ExpiresAt) {
			p.State, p.Version = PlanStateExpired, p.Version+1
		}
	}
	m.plans[plan.ExecutionID] = plan
	m.mu.Unlock()
	if fastPath {
		if res, err := m.executePlan(ctx, plan, true); err != nil {
			return nil, err
		} else {
			return &ProposeOutcome{"executed", clonePlan(plan), res, preflight}, nil
		}
	}
	return &ProposeOutcome{string(PlanStatePendingApproval), clonePlan(plan), nil, preflight}, nil
}
func (m *Manager) takePendingPlan(execID string, next func(*Plan, bool) error) (*Plan, error) {
	if execID = trim(execID); execID == "" {
		return nil, execErr(CodeInvalidArguments, failure.RetryNone, "executionId обязателен.")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	p, ok := m.plans[execID]
	if !ok {
		return nil, execErr(CodePlanNotFound, failure.RetryNone, fmt.Sprintf("План исполнения %s не найден.", execID))
	}
	expired := p.State == PlanStatePendingApproval && !clockNow(m.clock).Before(p.ExpiresAt)
	if expired {
		p.State, p.Version = PlanStateExpired, p.Version+1
	} else if p.State != PlanStatePendingApproval {
		return nil, execErr(CodeAlreadyConsumed, failure.RetryNone, fmt.Sprintf("План исполнения %s уже обработан (статус: %s).", execID, p.State))
	}
	if err := next(p, expired); err != nil {
		return nil, err
	}
	return clonePlan(p), nil
}
func (m *Manager) Confirm(ctx context.Context, opts ConfirmOptions) (*Result, error) {
	snapshot, err := m.takePendingPlan(opts.ExecutionID, func(p *Plan, expired bool) error {
		switch {
		case expired:
			return execErr(CodePlanExpired, failure.RetryAfterUserAction, "Срок действия одобрения истёк (TTL 15 мин). Сформируйте новый запрос sap_code_execute.")
		case trim(opts.EffectiveCodeDigest) != "" && !strings.EqualFold(trim(opts.EffectiveCodeDigest), p.EffectiveCodeDigest):
			return execErr(CodeDigestDrift, failure.RetryAfterUserAction, "Дайджест исполняемого кода не совпадает с одобренным планом (EXEC_DIGEST_DRIFT).")
		}
		eval := policy.EvaluateCodeExecPolicy(policy.CodeExecEvalInput{Env: p.Env, Profile: p.Request.Profile, Mode: p.Mode, Commit: p.Commit, HasUnsafeAST: p.Request.HasUnsafeAST, ProfilePolicy: p.Request.ProfilePolicy})
		if err := policy.AssertCodeExecAllowed(eval, true, opts.AcknowledgeDbCommit); err != nil {
			return err
		}
		p.State, p.Version = PlanStateRunning, p.Version+1
		return nil
	})
	if err != nil {
		return nil, err
	}
	if m.etagResolver != nil {
		if liveETags, err := m.etagResolver.ResolveTargetETags(ctx, snapshot.Request); err != nil {
			return m.failPlan(snapshot.ExecutionID, PlanStateFailed, err)
		} else if re := applyTargetETags(snapshot.Request, liveETags); ComputeEffectiveCodeDigest(re, re.DestinationDigest, hashPrincipal(re.Principal)) != snapshot.EffectiveCodeDigest {
			return m.failPlan(snapshot.ExecutionID, PlanStateFailed, execErr(CodeDigestDrift, failure.RetryAfterUserAction, "Целевой объект в SAP изменился после формирования карточки одобрения (EXEC_DIGEST_DRIFT). Перепроверьте объект и запросите новое одобрение."))
		}
	}
	if opts.GrantObjectAllowance && (!snapshot.AllowanceEligible || snapshot.Commit || snapshot.Request.HasUnsafeAST) {
		return m.failPlan(snapshot.ExecutionID, PlanStateFailed, execErr(policy.CodeExecCommitForbidden, failure.RetryNone, "15-минутное разрешение для объекта доступно только в режиме ROLLBACK WORK (commit=false) без опасных конструкций."))
	}
	res, err := m.executePlan(ctx, snapshot, false)
	if err != nil {
		return nil, err
	}
	if opts.GrantObjectAllowance && res.State == PlanStateSucceeded && res.RollbackVerified && !res.Commit {
		if e, gErr := m.allowances.Grant(AllowanceScope{trim(snapshot.Request.WorkspaceID), trim(snapshot.Request.ThreadID), trim(snapshot.Request.ProfileID), hashPrincipal(snapshot.Request.Principal)}, snapshot.ObjectKey, opts.AllowanceTTL, snapshot.Commit, snapshot.Request.HasUnsafeAST); gErr == nil {
			res.AllowanceGranted, res.AllowanceExpiresAt = true, e.ExpiresAt.UTC().Format(time.RFC3339)
		}
	}
	return res, nil
}
func (m *Manager) Dismiss(executionID string) (*Plan, error) {
	return m.takePendingPlan(executionID, func(p *Plan, expired bool) error {
		if !expired {
			p.State, p.Version = PlanStateDismissed, p.Version+1
		}
		return nil
	})
}
func (m *Manager) executePlan(ctx context.Context, plan *Plan, allowanceUsed bool) (*Result, error) {
	if m.executor == nil {
		return m.failPlan(plan.ExecutionID, PlanStateFailed, NewBridgeUnavailableFailure(nil))
	}
	scopeKey := trim(plan.Request.WorkspaceID) + "|" + hashPrincipal(plan.Request.Principal)
	m.mu.Lock()
	if m.activeTotal >= MaxGlobalConcurrent || m.activeScope[scopeKey] >= MaxScopeConcurrent {
		m.mu.Unlock()
		return m.failPlan(plan.ExecutionID, PlanStateFailed, execErr(CodeConcurrencyLimit, failure.RetryAfterUserAction, "Превышен лимит параллельных запусков ABAP-кода (макс. 1 на рабочую область/пользователя и 2 глобально). Дождитесь завершения текущего запуска."))
	}
	m.activeTotal, m.activeScope[scopeKey] = m.activeTotal+1, m.activeScope[scopeKey]+1
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		if m.activeTotal--; m.activeScope[scopeKey] <= 1 {
			delete(m.activeScope, scopeKey)
		} else {
			m.activeScope[scopeKey]--
		}
		m.mu.Unlock()
	}()
	forceRollback := !plan.Commit || plan.EnforceRollback
	commit := plan.Commit && !forceRollback
	callCtx, cancel := context.WithTimeout(ctx, time.Duration(plan.Request.TimeoutMs)*time.Millisecond)
	defer cancel()
	started := clockNow(m.clock)
	resp, callErr := m.executor.ExecuteCall(callCtx, BridgeCallRequest{plan.Mode, commit, forceRollback, plan.Request.TimeoutMs, plan.Request.MaxOutputBytes, plan.Request.MaxTableRows, plan.Request.FunctionName, plan.Request.Parameters, plan.Request.Steps, plan.EffectiveCodeDigest})
	elapsedMs := clockNow(m.clock).Sub(started).Milliseconds()
	if callErr != nil {
		st := PlanStateFailed
		if callCtx.Err() == context.DeadlineExceeded {
			st = PlanStateTimedOut
		}
		return m.failPlan(plan.ExecutionID, st, callErr)
	}
	switch {
	case resp == nil:
		return m.failPlan(plan.ExecutionID, PlanStateFailed, execErr(CodeBridgeUnavailable, failure.RetryNone, "Мост исполнения ABAP вернул пустой ответ."))
	case resp.Subrc == SubrcClientForbidden:
		return m.failPlan(plan.ExecutionID, PlanStateFailed, execErr(policy.CodeExecEnvForbidden, failure.RetryNone, "ABAP-мост Z_MCP_EXEC_CALL отклонил выполнение: категория манданта T000-CCCATEGORY не является DEV/Sandbox."))
	case forceRollback && !resp.RollbackVerified:
		return m.failPlan(plan.ExecutionID, PlanStateFailed, failure.New(CodeRollbackUnverified, "code_exec", failure.EffectUnknown, failure.RetryNone, "ABAP-мост не подтвердил выполнение ROLLBACK WORK (rollbackVerified=false). Результат отклонен по принципу fail-closed."))
	}
	raw := map[string]any{"subrc": resp.Subrc}
	for _, kv := range [5][3]any{{"stdoutLines", resp.StdoutLines, len(resp.StdoutLines)}, {"exporting", resp.Exporting, len(resp.Exporting)}, {"changing", resp.Changing, len(resp.Changing)}, {"tables", resp.Tables, len(resp.Tables)}, {"exception", resp.Exception, len(trim(resp.Exception))}} {
		if kv[2].(int) > 0 {
			raw[kv[0].(string)] = kv[1]
		}
	}
	sanAny, stats := SanitizeOutput(raw, plan.Request.Sanitize)
	sanMap, _ := sanAny.(map[string]any)
	finalState := PlanStateSucceeded
	if resp.Subrc != 0 || trim(resp.Exception) != "" {
		finalState = PlanStateFailed
	}
	m.failPlan(plan.ExecutionID, finalState, nil)
	return &Result{plan.ExecutionID, finalState, string(plan.Env), string(plan.Mode), commit, resp.RollbackVerified, cmp.Or(max(0, resp.DurationMs), max(0, elapsedMs)), plan.EffectiveCodeDigest, allowanceUsed, false, "", resp.Truncated, UntrustedDataNotice, nonNilMap(sanMap), stats}, nil
}
func (m *Manager) failPlan(execID string, state PlanState, err error) (*Result, error) {
	m.mu.Lock()
	if p, ok := m.plans[execID]; ok {
		p.State, p.Version = state, p.Version+1
	}
	m.mu.Unlock()
	return nil, err
}
func resolveRequestEnv(req Request) policy.Environment {
	explicit, has := policy.EnvUnknown, trim(string(req.Env)) != ""
	if norm, ok := policy.NormalizeCodeExecEnvironment(string(req.Env)); has && ok {
		explicit = norm
	}
	if req.Profile != nil {
		if pe := policy.ResolveCodeExecEnvironment(req.Profile); !has || !policy.IsCodeExecAllowedEnv(pe) {
			return pe
		}
	}
	return explicit
}
func hashPrincipal(principal string) string {
	if norm := up(principal); norm != "" {
		sum := sha256.Sum256([]byte("codeexec-principal:" + norm))
		return hex.EncodeToString(sum[:16])
	}
	return ""
}
func applyTargetETags(req Request, etags map[string]string) Request {
	if len(etags) > 0 && len(req.Steps) > 0 {
		req.Steps = slices.Clone(req.Steps)
		for i := range req.Steps {
			req.Steps[i].TargetETag = cmp.Or(trim(etags[req.Steps[i].TargetType+":"+req.Steps[i].TargetName]), req.Steps[i].TargetETag)
		}
	}
	return req
}
func clonePlan(p *Plan) *Plan {
	if p == nil {
		return nil
	}
	cp := *p
	cp.Targets = slices.Clone(p.Targets)
	return &cp
}
