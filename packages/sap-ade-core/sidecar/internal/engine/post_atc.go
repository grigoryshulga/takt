package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sap"
	"sap-ade-sidecar/internal/sappr"
	"sap-ade-sidecar/internal/store"
	"sap-ade-sidecar/internal/views"
)

var (
	errPostAtcRunStale    = errors.New("post-ATC run was superseded")
	errPostAtcEngineClose = errors.New("SAP ADE engine is closing")
)

const (
	postAtcDetachedTimeout = 5 * time.Second
	atcGateOff             = "off"
	atcGateWarn            = "warn"
	atcGateBlock           = "block"
	atcGateThresholdOff    = "off"
	atcGateThresholdP1     = "p1"
	atcGateThresholdP2     = "p2"
	atcGateThresholdP3     = "p3"
	atcGateActionWarn      = "warn"
	atcGateActionBlock     = "block"
)

type (
	postATCInput struct {
		WorkspaceID, ProfileID, OwnerThreadID, CommitOID, PublicationID, Title, Transport, Trigger, Variant string
		Transports                                                                                          []string
		Objects                                                                                             []views.SapPostAtcTarget
	}
	postATCRun struct {
		input                               postATCInput
		threshold, action, effectiveVariant string
		vp                                  views.Profile
		profRec                             *ProfileRecord
		running                             *views.SapPrPostAtcResult
	}
	postAtcRunState struct {
		gen    uint64
		cancel context.CancelFunc
	}
)

func prRunKey(prID string) string { return "pr:" + strings.TrimSpace(prID) }

func postAtcPreservesOldActionRequired(old, next *views.SapPrPostAtcResult) bool {
	return old != nil && old.Status == views.PostAtcStatusActionRequired && next != nil &&
		next.Status != views.PostAtcStatusPassed && next.Status != views.PostAtcStatusWarning && next.Status != views.PostAtcStatusActionRequired
}

func (e *Engine) logPostAtc(level, message string, meta map[string]any) {
	if e != nil && e.notifier != nil {
		_ = e.notifier.Log(level, message, meta)
	}
}
func (e *Engine) isEngineClosing() bool {
	if e == nil {
		return true
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.closed
}
func postAtcDetachedContext(ctx context.Context) (context.Context, context.CancelFunc) {
	if ctx == nil {
		return context.WithTimeout(context.Background(), postAtcDetachedTimeout)
	}
	return context.WithTimeout(context.WithoutCancel(ctx), postAtcDetachedTimeout)
}
func (e *Engine) serverBackgroundContext() context.Context {
	if e != nil && e.serverCtx != nil {
		return e.serverCtx
	}
	return context.Background()
}
func (e *Engine) beginPostATCRun(parent context.Context, key string) (context.Context, uint64, bool) {
	if parent == nil {
		parent = context.Background()
	}
	e.mu.Lock()
	closed, serverCtx := e.closed, e.serverCtx
	e.mu.Unlock()
	if closed {
		return nil, 0, false
	}
	e.postAtcMu.Lock()
	defer e.postAtcMu.Unlock()
	if e.postAtcRuns == nil {
		e.postAtcRuns = make(map[string]*postAtcRunState)
	}
	st := e.postAtcRuns[key]
	if st == nil {
		st = &postAtcRunState{}
		e.postAtcRuns[key] = st
	}
	if st.cancel != nil {
		st.cancel()
	}
	st.gen++
	ctx, cancel := context.WithCancel(parent)
	if serverCtx != nil && serverCtx != parent {
		stop, baseCancel := context.AfterFunc(serverCtx, cancel), cancel
		cancel = func() { stop(); baseCancel() }
	}
	st.cancel = cancel
	return ctx, st.gen, true
}
func (e *Engine) endPostATCRun(key string, gen uint64) {
	e.postAtcMu.Lock()
	if st := e.postAtcRuns[key]; st != nil && st.gen == gen && st.cancel != nil {
		st.cancel()
		st.cancel = nil
	}
	e.postAtcMu.Unlock()
}
func (e *Engine) spawnPostAtcTask(fn func()) bool {
	e.mu.Lock()
	if e.closed {
		e.mu.Unlock()
		return false
	}
	e.postAtcWG.Add(1)
	e.mu.Unlock()
	go func() { defer e.postAtcWG.Done(); fn() }()
	return true
}
func (e *Engine) withCurrentPostATCSave(ctx context.Context, key string, gen uint64, fn func(context.Context) (bool, error)) (bool, error) {
	e.postAtcMu.Lock()
	defer e.postAtcMu.Unlock()
	if st := e.postAtcRuns[key]; st == nil || st.gen != gen {
		return false, errPostAtcRunStale
	}
	if e.isEngineClosing() {
		return false, errPostAtcEngineClose
	}
	saveCtx, cancel := postAtcDetachedContext(ctx)
	defer cancel()
	return fn(saveCtx)
}
func normalizeTransportValues(values ...[]string) []string {
	seen := make(map[string]bool)
	var out []string
	for _, list := range values {
		for _, raw := range list {
			if up := strings.ToUpper(strings.TrimSpace(raw)); up != "" && canonical.IsValidTransport(up) && !seen[up] {
				seen[up] = true
				out = append(out, up)
			}
		}
	}
	sort.Strings(out)
	return out
}
func (e *Engine) postAtcBlockerForPR(ctx context.Context, pr *sappr.SapPullRequest) (*sappr.SapPrPostAtcBlocker, error) {
	if e == nil || pr == nil || e.prMgr == nil {
		return nil, nil
	}
	return e.prMgr.FindPostAtcBlockerForPR(ctx, pr, e.blockingPolicy(ctx, pr.WorkspaceID, pr.ProfileID, pr.OwnerThreadID))
}

func normalizeATCEnum(raw, def, field string, allowed ...string) (string, error) {
	t := strings.ToLower(strings.TrimSpace(raw))
	if t == "" {
		return def, nil
	}
	if !slices.Contains(allowed, t) {
		return "", fmt.Errorf("invalid %s %q (allowed: %s)", field, raw, strings.Join(allowed, ", "))
	}
	return t, nil
}
func normalizeATCGateMode(raw string) (string, error) {
	return normalizeATCEnum(raw, atcGateOff, "atcGateMode", atcGateOff, atcGateWarn, atcGateBlock)
}
func normalizeATCGateThreshold(raw string) (string, error) {
	return normalizeATCEnum(raw, atcGateThresholdOff, "atcGateThreshold", atcGateThresholdOff, atcGateThresholdP1, atcGateThresholdP2, atcGateThresholdP3)
}
func normalizeATCGateAction(raw string) (string, error) {
	return normalizeATCEnum(raw, atcGateActionWarn, "atcGateAction", atcGateActionWarn, atcGateActionBlock)
}
func legacyATCGateModeToPolicy(mode string) (string, string) {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case atcGateWarn:
		return atcGateThresholdP3, atcGateActionWarn
	case atcGateBlock:
		return atcGateThresholdP1, atcGateActionBlock
	default:
		return atcGateThresholdOff, atcGateActionWarn
	}
}
func policyToLegacyATCGateMode(threshold, action string) string {
	if t := strings.ToLower(strings.TrimSpace(threshold)); t == "" || t == atcGateThresholdOff {
		return atcGateOff
	}
	if strings.ToLower(strings.TrimSpace(action)) == atcGateActionBlock {
		return atcGateBlock
	}
	return atcGateWarn
}
func resolveProfileATCPolicy(profileMode, profileThreshold, profileAction string) (string, string) {
	threshold, action := legacyATCGateModeToPolicy(profileMode)
	if strings.TrimSpace(profileThreshold) != "" {
		if norm, err := normalizeATCGateThreshold(profileThreshold); err == nil {
			threshold = norm
		}
	}
	if strings.TrimSpace(profileAction) != "" {
		if norm, err := normalizeATCGateAction(profileAction); err == nil {
			action = norm
		}
	}
	return threshold, action
}
func (e *Engine) resolvePostATCPolicy(prof *ProfileRecord) (threshold, action, variant string) {
	if prof == nil {
		return atcGateThresholdOff, atcGateActionWarn, ""
	}
	threshold, action = resolveProfileATCPolicy(prof.ATCGateMode, prof.ATCGateThreshold, prof.ATCGateAction)
	return threshold, action, strings.TrimSpace(prof.DefaultCheckVariant)
}
func atcThresholdRankForPostATC(threshold string) int {
	return map[string]int{atcGateThresholdP1: 1, atcGateThresholdP2: 2, atcGateThresholdP3: 3}[strings.ToLower(strings.TrimSpace(threshold))]
}
func atcPriorityRankForPostATC(priority string) int {
	if r := map[string]int{"P1": 1, "P2": 2}[strings.ToUpper(strings.TrimSpace(priority))]; r > 0 {
		return r
	}
	return 3
}
func filterPostATCObjectTargets(objects []views.SapPostAtcTarget) []views.SapPostAtcTarget {
	seen, out := make(map[string]bool, len(objects)), make([]views.SapPostAtcTarget, 0, len(objects))
	for _, obj := range objects {
		canonType, name := sappr.CanonicalObjectType(obj.ObjectType), strings.ToUpper(strings.TrimSpace(obj.ObjectName))
		if (obj.Kind != "" && obj.Kind != "object") || canonType == "" || name == "" || canonType == "TRKORR" || canonType == "DEVC" || seen[canonType+":"+name] {
			continue
		}
		seen[canonType+":"+name] = true
		out = append(out, views.SapPostAtcTarget{Kind: "object", ObjectType: canonType, ObjectName: name, Package: strings.ToUpper(strings.TrimSpace(obj.Package))})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].ObjectType != out[j].ObjectType {
			return out[i].ObjectType < out[j].ObjectType
		}
		return out[i].ObjectName < out[j].ObjectName
	})
	return out
}

func (e *Engine) preparePostATCRun(ctx context.Context, in postATCInput) (*postATCRun, bool, error) {
	in.Trigger = firstNonEmptyStr(in.Trigger, views.PostAtcTriggerAuto)
	rc, err := e.resolveThreadContextByID(ctx, in.WorkspaceID, in.OwnerThreadID, true)
	if err != nil {
		return nil, false, err
	}
	var vp views.Profile
	var profRec *ProfileRecord
	if rc != nil {
		profRec, vp = rc.Profile, e.profileRecordToViewsProfile(ctx, *rc.Profile)
	} else {
		vp, profRec, _, _, err = e.resolveProfileForRPCWithEnv(ctx, in.WorkspaceID, in.ProfileID, "", "", "sap.pr.postAtcRerun")
		if err != nil {
			return nil, false, err
		}
	}
	if profRec == nil {
		profRec = &ProfileRecord{ID: vp.ID, System: vp.System, Client: vp.Client, BaseURL: vp.BaseURL}
	}
	threshold, action, variant := e.resolvePostATCPolicy(profRec)
	if in.Trigger == views.PostAtcTriggerAuto && strings.EqualFold(strings.TrimSpace(threshold), atcGateThresholdOff) {
		return nil, true, nil
	}
	postATCEnv := profRec.PrimaryEnv()
	if !policy.IsValidEnvironment(string(postATCEnv)) {
		return nil, false, policy.NewLandscapeEnvUnknownError(profRec.ID, "sap.pr.postAtcRerun")
	}
	transports, objects := normalizeTransportValues([]string{in.Transport}, in.Transports), filterPostATCObjectTargets(in.Objects)
	var (
		scope       views.SapPostAtcTarget
		targets     []views.SapPostAtcTarget
		targetLabel string
	)
	switch len(transports) {
	case 0:
		scope = views.SapPostAtcTarget{Kind: "object"}
		if len(objects) == 1 {
			scope.ObjectType, scope.ObjectName = objects[0].ObjectType, objects[0].ObjectName
		}
		targets, targetLabel = append([]views.SapPostAtcTarget(nil), objects...), sappr.PostAtcTargetLabelObjects
	case 1:
		scope, targets, targetLabel = views.SapPostAtcTarget{Kind: "transport", Trkorr: transports[0]}, []views.SapPostAtcTarget{{Kind: "transport", Trkorr: transports[0]}}, transports[0]
	default:
		scope, targetLabel = views.SapPostAtcTarget{Kind: "transport"}, strings.Join(transports, ", ")
		for _, tr := range transports {
			targets = append(targets, views.SapPostAtcTarget{Kind: "transport", Trkorr: tr})
		}
		targets = append(targets, objects...)
	}
	effectiveVariant, now := firstNonEmptyStr(in.Variant, variant), time.Now().UTC().Format(time.RFC3339Nano)
	return &postATCRun{
		input: in, threshold: threshold, action: action, effectiveVariant: effectiveVariant, vp: vp, profRec: profRec,
		running: &views.SapPrPostAtcResult{
			Status: views.PostAtcStatusRunning, Trigger: in.Trigger, Threshold: threshold, Action: action,
			Variant: firstNonEmptyStr(effectiveVariant, sap.DefaultATCVariant), Scope: scope, TargetLabel: targetLabel,
			Env: string(postATCEnv), System: vp.System, Client: vp.Client,
			Findings: []views.SapPostAtcFinding{}, Targets: append([]views.SapPostAtcTarget(nil), targets...),
			CheckedAt: now, UpdatedAt: now, CommitOID: strings.TrimSpace(in.CommitOID), PublicationID: strings.TrimSpace(in.PublicationID),
		},
	}, false, nil
}
func errorPostATCResult(in postATCInput, err error) *views.SapPrPostAtcResult {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	return &views.SapPrPostAtcResult{
		Status: views.PostAtcStatusError, Trigger: in.Trigger, Findings: []views.SapPostAtcFinding{},
		CheckedAt: now, UpdatedAt: now, Error: err.Error(), ErrorCode: "SAP_ATC_FAILED",
		CommitOID: strings.TrimSpace(in.CommitOID), PublicationID: strings.TrimSpace(in.PublicationID), Env: string(policy.EnvUnknown),
	}
}
func (e *Engine) executePostATCRun(ctx context.Context, run *postATCRun) *views.SapPrPostAtcResult {
	if run == nil || run.running == nil {
		return nil
	}
	res, now := *run.running, time.Now().UTC().Format(time.RFC3339Nano)
	res.CheckedAt, res.UpdatedAt, res.Findings, res.Status = now, now, []views.SapPostAtcFinding{}, views.PostAtcStatusSkipped
	if len(res.Targets) == 0 {
		return &res
	}
	env, ok := policy.NormalizeEnvironment(res.Env)
	if !ok {
		res.Status, res.Error, res.ErrorCode, res.UpdatedAt = views.PostAtcStatusError, policy.NewLandscapeEnvUnknownError("", "sap.pr.postAtcRerun").Error(), policy.CodeLandscapeEnvUnknown, time.Now().UTC().Format(time.RFC3339Nano)
		return &res
	}
	findings, seen, finalVariant := []views.SapPostAtcFinding{}, make(map[string]bool), strings.TrimSpace(run.effectiveVariant)
	for _, tgt := range res.Targets {
		checkRes, err := e.runATCCheck(ctx, run.vp, env, run.profRec, sap.ATCScope{Kind: tgt.Kind, ObjectType: tgt.ObjectType, ObjectName: tgt.ObjectName, Package: tgt.Package, Trkorr: tgt.Trkorr}, run.effectiveVariant, nil, nil)
		if err != nil {
			res.Status, res.Error, res.ErrorCode, res.UpdatedAt = views.PostAtcStatusError, err.Error(), "SAP_ATC_UNAVAILABLE", time.Now().UTC().Format(time.RFC3339Nano)
			return &res
		}
		finalVariant, res.System, res.Client = firstNonEmptyStr(finalVariant, checkRes.Variant), firstNonEmptyStr(res.System, checkRes.System), firstNonEmptyStr(res.Client, checkRes.Client)
		res.Env = firstNonEmptyStr(checkRes.Env, res.Env)
		for _, f := range checkRes.Findings {
			k := fmt.Sprintf("%s|%s|%s|%s|%d|%d|%s|%s", f.Priority, f.ObjectType, f.ObjectName, f.Include, f.Line, f.Column, f.CheckTitle, f.Message)
			if !seen[k] {
				seen[k] = true
				findings = append(findings, views.SapPostAtcFinding{
					Priority: f.Priority, CheckTitle: f.CheckTitle, Message: f.Message, ObjectType: f.ObjectType, ObjectName: f.ObjectName,
					Include: f.Include, Line: f.Line, Column: f.Column, SapURI: f.SapURI, Pragma: f.Pragma, PseudoComment: f.PseudoComment, Suppressible: f.Suppressible,
				})
			}
		}
	}
	var summary, violatingSummary views.SapPostAtcSummary
	maxRank, violatingCount := atcThresholdRankForPostATC(run.threshold), 0
	inc := func(s *views.SapPostAtcSummary, rank int) {
		switch rank {
		case 1:
			s.P1++
		case 2:
			s.P2++
		default:
			s.P3++
		}
	}
	for _, f := range findings {
		rank := atcPriorityRankForPostATC(f.Priority)
		inc(&summary, rank)
		if maxRank > 0 && rank <= maxRank {
			violatingCount++
			inc(&violatingSummary, rank)
		}
	}
	summary.Total, violatingSummary.Total = summary.P1+summary.P2+summary.P3, violatingSummary.P1+violatingSummary.P2+violatingSummary.P3
	res.Summary, res.ViolatingSummary, res.ViolatingCount, res.Findings = summary, violatingSummary, violatingCount, findings
	res.Variant, res.Threshold, res.Action = firstNonEmptyStr(finalVariant, sap.DefaultATCVariant), run.threshold, run.action
	switch {
	case maxRank == 0 && len(findings) > 0:
		res.Status = views.PostAtcStatusWarning
	case violatingCount > 0 && strings.EqualFold(strings.TrimSpace(run.action), atcGateActionBlock):
		res.Status = views.PostAtcStatusActionRequired
	case violatingCount > 0:
		res.Status = views.PostAtcStatusWarning
	default:
		res.Status = views.PostAtcStatusPassed
	}
	res.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	return &res
}
func (e *Engine) recordPostATCAuditEvent(ctx context.Context, workspaceID string, pr *sappr.SapPullRequest, actor string, res *views.SapPrPostAtcResult, saveErr error) {
	if e == nil || e.audit == nil || e.isEngineClosing() {
		return
	}
	meta, proposalID := map[string]any{}, ""
	if pr != nil {
		proposalID = pr.ID
		meta["prId"], meta["prNumber"], meta["commitOid"] = pr.ID, pr.Number, pr.HeadCommitOID
		if saveErr == nil {
			setIfNonEmpty(meta, "transport", sappr.PRTransportForPostAtc(pr))
		}
	}
	if res != nil {
		meta["status"], meta["trigger"] = res.Status, res.Trigger
		if saveErr == nil {
			meta["threshold"], meta["action"], meta["variant"], meta["summary"], meta["violatingSummary"] = res.Threshold, res.Action, res.Variant, res.Summary, res.ViolatingSummary
		}
	}
	outcome, errCode, errMsg := "succeeded", "", ""
	if saveErr != nil {
		outcome, errCode, errMsg = "failed", "POST_ATC_SAVE_FAILED", saveErr.Error()
	} else if res != nil {
		errCode, errMsg = res.ErrorCode, res.Error
		if res.Status == views.PostAtcStatusError {
			outcome = "failed"
		} else if res.Status == views.PostAtcStatusActionRequired || res.Status == views.PostAtcStatusWarning {
			outcome = "warning"
		}
	}
	auditCtx, cancel := postAtcDetachedContext(ctx)
	defer cancel()
	e.audit.Record(auditCtx, store.AuditEventDraft{
		Actor: firstNonEmptyStr(actor, "system"), Kind: "execute", WorktreeID: workspaceID,
		Tool: "sap_pr_post_atc", Operation: "sap_pr_post_atc", ProposalID: proposalID,
		Decision: string(policy.DecisionConfirm), Outcome: outcome, ErrorCode: errCode, ErrorMessage: errMsg, Metadata: meta,
	}, store.SanitizeOptions{})
}
func (e *Engine) savePRPostAtcIfCurrent(ctx context.Context, key string, gen uint64, prID, expectedCommit string, result *views.SapPrPostAtcResult) (*sappr.SapPullRequest, bool, error) {
	var updated *sappr.SapPullRequest
	stored, err := e.withCurrentPostATCSave(ctx, key, gen, func(saveCtx context.Context) (bool, error) {
		current, err := e.prMgr.Get(saveCtx, prID)
		if err != nil {
			return false, err
		}
		if (expectedCommit != "" && strings.TrimSpace(current.HeadCommitOID) != strings.TrimSpace(expectedCommit)) ||
			(result != nil && strings.TrimSpace(result.CommitOID) != "" && strings.TrimSpace(current.HeadCommitOID) != strings.TrimSpace(result.CommitOID)) {
			return false, errPostAtcRunStale
		}
		if postAtcPreservesOldActionRequired(current.PostAtc, result) {
			updated = current
			return false, nil
		}
		u, err := e.prMgr.SetPostAtc(saveCtx, prID, result)
		if err != nil {
			if sappr.IsCode(err, sappr.ErrCodePostAtcStale) {
				return false, errPostAtcRunStale
			}
			return false, err
		}
		updated = u
		return true, nil
	})
	return updated, stored, err
}
func (e *Engine) getPRDetached(ctx context.Context, prID string) (*sappr.SapPullRequest, error) {
	if e == nil || e.prMgr == nil || e.isEngineClosing() {
		return nil, errPostAtcEngineClose
	}
	getCtx, cancel := postAtcDetachedContext(ctx)
	defer cancel()
	return e.prMgr.Get(getCtx, prID)
}
func (e *Engine) executePRPostATCPipeline(runCtx, outerCtx context.Context, key string, gen uint64, pr *sappr.SapPullRequest, trigger, variant, actor string, background bool) (*sappr.SapPullRequest, *views.SapPrPostAtcResult, error) {
	tr := sappr.PRTransportForPostAtc(pr)
	in := postATCInput{
		WorkspaceID: pr.WorkspaceID, ProfileID: pr.ProfileID, OwnerThreadID: pr.OwnerThreadID,
		CommitOID: pr.HeadCommitOID, PublicationID: pr.ID, Title: pr.Title,
		Transport: tr, Transports: normalizeTransportValues([]string{tr}), Objects: sappr.PostAtcObjectsFromPR(pr), Trigger: trigger, Variant: variant,
	}
	var lastPR *sappr.SapPullRequest
	saveRes := func(res *views.SapPrPostAtcResult, isFinal bool) (bool, error) {
		updated, stored, err := e.savePRPostAtcIfCurrent(outerCtx, key, gen, pr.ID, pr.HeadCommitOID, res)
		if updated != nil {
			lastPR = updated
		}
		if err != nil && !errors.Is(err, errPostAtcRunStale) && !errors.Is(err, errPostAtcEngineClose) {
			e.logPostAtc("warn", "failed to persist post-ATC result", map[string]any{"workspaceId": pr.WorkspaceID, "prId": pr.ID, "error": err.Error(), "final": isFinal})
			e.recordPostATCAuditEvent(outerCtx, pr.WorkspaceID, pr, actor, res, err)
		}
		if stored && lastPR != nil {
			e.emitPrChanged(lastPR)
		}
		return stored, err
	}
	commitFinal := func(res *views.SapPrPostAtcResult, returnErr error) (*sappr.SapPullRequest, *views.SapPrPostAtcResult, error) {
		stored, saveErr := saveRes(res, true)
		target := lastPR
		if target == nil {
			target = pr
		}
		if saveErr != nil {
			if background && errors.Is(saveErr, errPostAtcRunStale) {
				e.recordPostATCAuditEvent(outerCtx, pr.WorkspaceID, target, actor, res, nil)
			}
			if errors.Is(saveErr, errPostAtcRunStale) && !background {
				if cur, err := e.getPRDetached(outerCtx, pr.ID); err == nil && cur != nil {
					return cur, cur.PostAtc, nil
				}
			}
			return lastPR, res, saveErr
		}
		e.recordPostATCAuditEvent(outerCtx, pr.WorkspaceID, target, actor, res, nil)
		if !stored && !background && returnErr == nil {
			if cur, err := e.getPRDetached(outerCtx, pr.ID); err == nil && cur != nil {
				return cur, cur.PostAtc, nil
			}
		}
		return lastPR, res, returnErr
	}
	run, autoOff, prepErr := e.preparePostATCRun(runCtx, in)
	if prepErr != nil {
		return commitFinal(errorPostATCResult(in, prepErr), prepErr)
	}
	if autoOff {
		_, saveErr := saveRes(nil, true)
		return lastPR, nil, saveErr
	}
	preserve := false
	if background {
		if pr.PostAtc != nil && pr.PostAtc.Status == views.PostAtcStatusActionRequired {
			preserve = true
		} else if cur, err := e.getPRDetached(outerCtx, pr.ID); err != nil || (cur != nil && cur.PostAtc != nil && cur.PostAtc.Status == views.PostAtcStatusActionRequired) {
			preserve = true
		}
	}
	if !preserve {
		if _, saveErr := saveRes(run.running, false); saveErr != nil && !background {
			return lastPR, run.running, saveErr
		}
	}
	return commitFinal(e.executePostATCRun(runCtx, run), nil)
}
func (e *Engine) runPRPostATC(ctx context.Context, pr *sappr.SapPullRequest, trigger, variant, actor string) (*sappr.SapPullRequest, *views.SapPrPostAtcResult, error) {
	if pr == nil || pr.State != sappr.StateMerged {
		return nil, nil, errors.New("Повтор ATC доступен только после публикации PR в SAP.")
	}
	if e == nil || e.prMgr == nil {
		return nil, nil, errors.New("SAP PR subsystem is not initialized")
	}
	key := prRunKey(pr.ID)
	runCtx, gen, ok := e.beginPostATCRun(ctx, key)
	if !ok {
		return nil, nil, errPostAtcEngineClose
	}
	defer e.endPostATCRun(key, gen)
	lastPR, res, err := e.executePRPostATCPipeline(runCtx, ctx, key, gen, pr, trigger, variant, actor, false)
	if lastPR == nil && err == nil {
		lastPR, _ = e.getPRDetached(ctx, pr.ID)
	}
	return lastPR, res, err
}
func (e *Engine) startPRPostATCBackground(pr *sappr.SapPullRequest, trigger, variant string) {
	if e == nil || e.prMgr == nil || pr == nil {
		return
	}
	prCopy, key := *pr, prRunKey(pr.ID)
	ctx, gen, ok := e.beginPostATCRun(e.serverBackgroundContext(), key)
	if !ok {
		return
	}
	if !e.spawnPostAtcTask(func() {
		defer e.endPostATCRun(key, gen)
		_, _, _ = e.executePRPostATCPipeline(ctx, ctx, key, gen, &prCopy, trigger, variant, "system", true)
	}) {
		e.endPostATCRun(key, gen)
	}
}
func (b *engineMergeBackend) TriggerPostPublishATC(_ context.Context, pr *sappr.SapPullRequest) {
	if b != nil && b.engine != nil && pr != nil {
		b.engine.startPRPostATCBackground(pr, views.PostAtcTriggerAuto, "")
	}
}
func (b *engineMergeBackend) PostAtcBlockerForPR(ctx context.Context, pr *sappr.SapPullRequest) (*sappr.SapPrPostAtcBlocker, error) {
	if b == nil || b.engine == nil || pr == nil {
		return nil, nil
	}
	return b.engine.postAtcBlockerForPR(ctx, pr)
}
func (e *Engine) rpcPrPostAtcRerun(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	var in struct {
		prLocatorInput
		Variant, CheckVariant string
	}
	if err := unmarshalRPCParams(raw, &in); err != nil {
		return nil, err
	}
	pr, err := e.resolvePR(ctx, in.prLocatorInput, caller)
	if err != nil {
		return nil, err
	}
	actor := "human"
	if caller != nil && strings.EqualFold(strings.TrimSpace(caller.Surface), "agent") {
		actor = "agent"
	}
	updated, _, runErr := e.runPRPostATC(ctx, pr, views.PostAtcTriggerManual, firstNonEmptyStr(in.Variant, in.CheckVariant), actor)
	if updated == nil {
		if runErr != nil {
			return nil, runErr
		}
		return nil, errors.New("Не удалось выполнить post-ATC проверку.")
	}
	rec := e.toSapPullRequestRecordWithParent(ctx, updated)
	return map[string]any{"pr": rec, "pullRequest": rec}, nil
}
func (e *Engine) blockingPolicy(ctx context.Context, ws, id, threadID string) sappr.PostAtcPolicy {
	var (
		loaded            bool
		threshold, action string
	)
	return func(r *views.SapPrPostAtcResult) bool {
		if !loaded {
			var (
				prof *ProfileRecord
				err  error
			)
			tid := strings.TrimSpace(threadID)
			if tid == "" {
				if caller := callerFocusFromContext(ctx); caller != nil {
					tid = strings.TrimSpace(caller.ThreadId)
				}
			}
			if tid != "" && strings.TrimSpace(ws) != "" {
				if rc, rErr := e.resolveThreadContextByID(ctx, ws, tid, true); rErr == nil && rc != nil {
					prof = rc.Profile
				} else {
					err = rErr
				}
			} else {
				_, prof, _, _, err = e.resolveProfileForRPCWithEnv(ctx, ws, id, "", "", "sap.pr.postAtcRerun")
			}
			if err != nil || prof == nil {
				return true
			}
			threshold, action, _ = e.resolvePostATCPolicy(prof)
			loaded = true
		}
		return applyBlockingPolicy(r, threshold, action)
	}
}
func applyBlockingPolicy(r *views.SapPrPostAtcResult, threshold, action string) bool {
	rank := atcThresholdRankForPostATC(threshold)
	if rank == 0 || action != "block" {
		return false
	}
	v := r.Summary
	if v.P1+v.P2+v.P3 == 0 {
		v = r.ViolatingSummary
	}
	if rank < 3 {
		v.P3 = 0
	}
	if rank < 2 {
		v.P2 = 0
	}
	v.Total = v.P1 + v.P2 + v.P3
	r.ViolatingSummary = v
	return v.Total > 0
}
