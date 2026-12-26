package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/operations"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/store"
	"sap-ade-sidecar/internal/views"
)

const (
	defaultTrackerListLimit = 50
	maxTrackerListLimit     = 100
)

var (
	copyTransportTitleRe = regexp.MustCompile(`(?i)^(?:[A-Z][A-Z0-9]+-\d+[\s:.\-]+)?COPY(?:\b|[\s:.\-])`)
	copyTransportQueryRe = regexp.MustCompile(`(?i)(?:^|[^a-z0-9_])copy(?:$|[^a-z0-9_])`)
)

func IsCopyTransportTitle(title string) bool {
	return copyTransportTitleRe.MatchString(strings.TrimSpace(title))
}
func IsCopyTransport(requestType, title string) bool {
	return strings.EqualFold(strings.TrimSpace(requestType), "T") || IsCopyTransportTitle(title)
}
func QueryAllowsCopyTransport(query, itemKey string) bool {
	q := strings.TrimSpace(query)
	return q != "" && (copyTransportQueryRe.MatchString(q) || strings.EqualFold(q, strings.TrimSpace(itemKey)))
}

type TransportTrackerScope struct {
	Scope         string                                `json:"scope"`
	ProfileID     string                                `json:"profileId"`
	System        string                                `json:"system"`
	Client        string                                `json:"client"`
	Label         string                                `json:"label"`
	User          string                                `json:"user"`
	Env           string                                `json:"env"`
	Writable      bool                                  `json:"writable"`
	AvailableEnvs []string                              `json:"availableEnvs,omitempty"`
	Environments  map[string]PublicLandscapeEnvironment `json:"environments,omitempty"`
}
type TransportTrackerScopesResult struct {
	Configured bool                    `json:"configured"`
	Scopes     []TransportTrackerScope `json:"scopes"`
}
type TransportTrackerListItem struct {
	Key              string `json:"key"`
	Title            string `json:"title"`
	Status           string `json:"status"`
	RequestType      string `json:"requestType"`
	RequestTypeLabel string `json:"requestTypeLabel"`
	Owner            string `json:"owner"`
	TargetSystem     string `json:"targetSystem"`
	UpdatedAt        string `json:"updatedAt"`
	CreatedAt        string `json:"createdAt"`
	TaskCount        int    `json:"taskCount"`
	ObjectCount      int    `json:"objectCount"`
}
type TransportTrackerListResult struct {
	Viewer     string                     `json:"viewer"`
	Items      []TransportTrackerListItem `json:"items"`
	NextCursor *string                    `json:"nextCursor"`
}
type TransportTrackerTask struct {
	Number      string `json:"number"`
	Owner       string `json:"owner"`
	Status      string `json:"status"`
	Description string `json:"description"`
}
type TransportTrackerObject struct {
	PgmID       string `json:"pgmid"`
	Object      string `json:"object"`
	ObjName     string `json:"objName"`
	Description string `json:"description"`
}
type TransportTrackerGetResult struct {
	Viewer           string                        `json:"viewer"`
	Env              string                        `json:"env,omitempty"`
	Writable         bool                          `json:"writable"`
	Key              string                        `json:"key"`
	Title            string                        `json:"title"`
	Status           string                        `json:"status"`
	RequestType      string                        `json:"requestType"`
	RequestTypeLabel string                        `json:"requestTypeLabel"`
	Owner            string                        `json:"owner"`
	IsOwn            bool                          `json:"isOwn"`
	TargetSystem     string                        `json:"targetSystem"`
	UpdatedAt        string                        `json:"updatedAt"`
	CreatedAt        string                        `json:"createdAt"`
	Tasks            []TransportTrackerTask        `json:"tasks"`
	Objects          []TransportTrackerObject      `json:"objects"`
	Route            []TransportStmsStage          `json:"route,omitempty"`
	ImportHistory    *TransportImportHistoryResult `json:"importHistory"`
}
type TransportTrackerCreateResult struct {
	Key    string `json:"key"`
	Title  string `json:"title"`
	Status string `json:"status"`
	Owner  string `json:"owner"`
	Task   string `json:"task"`
}

func profileRecordToPolicyInfo(p ProfileRecord) *policy.ProfileInfo {
	n := normalizeLandscapeProfile(p)
	return &policy.ProfileInfo{ID: n.ID, Env: string(n.PrimaryEnv()), Label: n.Label, System: n.System, Client: n.Client, Tier: n.Tier}
}
func isTrackerProfileWritable(p ProfileRecord) (policy.Environment, bool) {
	info := profileRecordToPolicyInfo(p)
	env := policy.ResolveSapEnvironment(info)
	if env != policy.EnvDEV || p.ReadOnly || (p.AllowWrites != nil && !*p.AllowWrites) {
		return env, false
	}
	eval := policy.EvaluateEnvPolicy(policy.DefaultEnvPolicy(), policy.EvalInput{Env: env, Profile: info, Operation: "sap_create_transport"})
	return env, eval.Decision != policy.DecisionDeny
}
func (e *Engine) resolveTrackerScope(ctx context.Context, scope string) (views.Profile, ProfileRecord, error) {
	trimmed := strings.TrimSpace(scope)
	if trimmed == "" {
		return views.Profile{}, ProfileRecord{}, errors.New("Укажите scope (систему или профиль SAP).")
	}
	if e.settingsMgr == nil {
		return views.Profile{}, ProfileRecord{}, errors.New("Настройки SAP не инициализированы.")
	}
	cfg, err := e.settingsMgr.Load(ctx)
	if err != nil {
		return views.Profile{}, ProfileRecord{}, err
	}
	chosen, err := findProfileByIDOrSystem(cfg, trimmed, trimmed)
	if err != nil {
		return views.Profile{}, ProfileRecord{}, fmt.Errorf("Профиль SAP для scope %q не найден.", trimmed)
	}
	resolved, err := e.settingsMgr.CredentialsFor(ctx, *chosen, false)
	if err != nil {
		return views.Profile{}, ProfileRecord{}, err
	}
	vp := e.profileRecordToViewsProfile(ctx, resolved)
	if strings.TrimSpace(vp.User) == "" || strings.TrimSpace(vp.Password) == "" {
		return views.Profile{}, ProfileRecord{}, fmt.Errorf("Для профиля %s не заданы учётные данные SAP.", resolved.System)
	}
	return vp, resolved, nil
}
func (e *Engine) rpcTransportsTrackerScopes(ctx context.Context, _ json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	if e.settingsMgr == nil {
		return TransportTrackerScopesResult{Scopes: []TransportTrackerScope{}}, nil
	}
	cfg, err := e.settingsMgr.Load(ctx)
	if err != nil {
		return nil, err
	}
	defaultProfileID := ""
	if e.settingsStore != nil {
		if all, err := e.settingsStore.GetAll(ctx); err == nil {
			defaultProfileID = firstNonEmptyStr(decodeSettingString(all, "defaultProfileId", ""), decodeSettingString(all, "defaultProfile", ""))
		}
	}
	type candidate struct {
		scope           TransportTrackerScope
		priority, order int
	}
	bySystem := make(map[string]candidate)
	for idx, p := range cfg.ProfileList {
		sys := strings.TrimSpace(p.System)
		if sys == "" || strings.TrimSpace(p.BaseURL) == "" {
			continue
		}
		resolved, cErr := e.settingsMgr.CredentialsFor(ctx, p, false)
		if cErr != nil {
			continue
		}
		vp := e.profileRecordToViewsProfile(ctx, resolved)
		if strings.TrimSpace(vp.User) == "" || strings.TrimSpace(vp.Password) == "" {
			continue
		}
		env, writable := isTrackerProfileWritable(resolved)
		prio := 0
		if resolved.Verification != "unverified" {
			prio += 2
		}
		if defaultProfileID != "" && resolved.ID == defaultProfileID {
			prio++
		}
		sysKey := strings.ToLower(sys)
		item := candidate{
			scope: TransportTrackerScope{
				Scope: sys, ProfileID: resolved.ID, System: sys, Client: resolved.Client,
				Label: firstNonEmptyStr(resolved.Label, strings.TrimSpace(sys+" "+resolved.Client)),
				User:  strings.ToUpper(strings.TrimSpace(vp.User)), Env: string(env), Writable: writable,
				AvailableEnvs: resolved.AvailableEnvs(), Environments: resolved.ToPublicEnvironments(),
			},
			priority: prio, order: idx,
		}
		if prev, ok := bySystem[sysKey]; !ok || item.priority > prev.priority {
			if ok {
				item.order = prev.order
			}
			bySystem[sysKey] = item
		}
	}
	ordered := make([]candidate, 0, len(bySystem))
	for _, c := range bySystem {
		ordered = append(ordered, c)
	}
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].order < ordered[j].order })
	scopes := make([]TransportTrackerScope, len(ordered))
	for i, c := range ordered {
		scopes[i] = c.scope
	}
	return TransportTrackerScopesResult{Configured: len(scopes) > 0, Scopes: scopes}, nil
}
func (e *Engine) rpcTransportsTrackerList(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		Scope, TargetEnv, State, Involvement, Viewer, Query, Sort, Cursor string
		Limit                                                             int
	}](raw)
	vp, profRec, err := e.resolveTrackerScope(ctx, in.Scope)
	if err != nil {
		return nil, err
	}
	allowE070 := true
	if strings.TrimSpace(in.TargetEnv) != "" {
		target, err := e.resolveReadTarget(ctx, &profRec, in.TargetEnv, "sap.transports.trackerList")
		if err != nil {
			return nil, err
		}
		vp, allowE070 = target.Profile, target.Env != policy.EnvPRD || target.Capabilities.SE16Read
	}
	viewer := strings.ToUpper(firstNonEmptyStr(in.Viewer, vp.User))
	state, involvement := strings.ToLower(strings.TrimSpace(in.State)), firstNonEmptyStr(strings.ToLower(strings.TrimSpace(in.Involvement)), "all")
	statuses := []string{"D"}
	switch state {
	case "closed", "released", "r":
		statuses = []string{"R"}
	case "all":
		statuses = []string{"D", "R"}
	}
	cts, cands := e.newCTSClient(vp), newCTSCandidateSet()
	var (
		errMu    sync.Mutex
		firstErr error
		wg       sync.WaitGroup
	)
	onRows := func(rows []map[string]any) { cands.mu.Lock(); cands.ingestRawRows(rows); cands.mu.Unlock() }
	cts.spawnListByStatuses(ctx, &wg, statuses, onRows, func(rErr error) {
		errMu.Lock()
		if firstErr == nil {
			firstErr = rErr
		}
		errMu.Unlock()
	})
	if (state == "closed" || state == "all" || involvement != "all") && viewer != "" {
		cts.spawnListByUsers(ctx, &wg, []string{viewer}, statuses, onRows)
	}
	wg.Wait()
	if len(cands.items) == 0 && firstErr != nil {
		return nil, firstErr
	}
	if allowE070 {
		var need []string
		for tr, c := range cands.items {
			if !c.HasExplicitType || c.TargetSystem == "" {
				need = append(need, tr)
			}
		}
		for tr, meta := range cts.queryE070Meta(ctx, need) {
			if c, ok := cands.items[tr]; ok {
				if !c.HasExplicitType && meta.TRFunction != "" {
					c.RequestType, c.HasExplicitType = meta.TRFunction, true
				}
				c.TargetSystem = firstNonEmptyStr(c.TargetSystem, meta.TargetSystem)
			}
		}
	}
	queryLower := strings.ToLower(strings.TrimSpace(in.Query))
	filtered := make([]TransportTrackerListItem, 0, len(cands.items))
	for _, c := range cands.items {
		if IsCopyTransport(c.RequestType, c.Description) && !QueryAllowsCopyTransport(in.Query, c.Trkorr) {
			continue
		}
		if involvement != "all" && viewer != "" {
			if authored := involvement == "authored" || involvement == "created"; (authored && c.Owner != viewer) || (!authored && c.Owner != viewer && !c.TaskOwners[viewer]) {
				continue
			}
		}
		if queryLower != "" {
			haystack := strings.ToLower(c.Trkorr + " " + c.Description + " " + c.Owner + " " + c.TargetSystem)
			if strings.EqualFold(c.RequestType, "T") {
				haystack += " copy " + strings.ToLower(requestTypeLabel(c.RequestType))
			}
			if !strings.Contains(haystack, queryLower) {
				continue
			}
		}
		filtered = append(filtered, TransportTrackerListItem{
			Key: c.Trkorr, Title: c.Description, Status: c.RawStatus,
			RequestType: c.RequestType, RequestTypeLabel: requestTypeLabel(c.RequestType),
			Owner: c.Owner, TargetSystem: c.TargetSystem, UpdatedAt: c.ChangedAt, CreatedAt: c.CreatedAt,
			TaskCount: max(c.TaskCount, len(c.TaskNums)), ObjectCount: c.ObjectCount,
		})
	}
	asc := strings.EqualFold(strings.TrimSpace(in.Sort), "asc") || strings.EqualFold(strings.TrimSpace(in.Sort), "updated_asc")
	sort.Slice(filtered, func(i, j int) bool {
		if filtered[i].UpdatedAt != filtered[j].UpdatedAt {
			return (filtered[i].UpdatedAt < filtered[j].UpdatedAt) == asc
		}
		return (filtered[i].Key < filtered[j].Key) == asc
	})
	page, nextCursor, _ := paginateSlice(filtered, parseCursorOffset(in.Cursor), clampLimit(in.Limit, defaultTrackerListLimit, maxTrackerListLimit))
	return TransportTrackerListResult{Viewer: viewer, Items: page, NextCursor: nextCursor}, nil
}
func (e *Engine) rpcTransportsTrackerGet(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct{ Scope, TargetEnv, Key string }](raw)
	key := strings.ToUpper(strings.TrimSpace(in.Key))
	if !canonical.IsValidTransport(key) {
		return nil, errors.New("Укажите корректный номер транспортного запроса SAP.")
	}
	vp, profRec, err := e.resolveTrackerScope(ctx, in.Scope)
	if err != nil {
		return nil, err
	}
	resolvedEnv, writable := isTrackerProfileWritable(profRec)
	allowE070, prdStmsAllowed := true, true
	if _, hasPRD := profRec.Environment(policy.EnvPRD); hasPRD {
		prdStmsAllowed = profRec.EffectiveCapabilities(policy.EnvPRD).STMSStatus
	}
	if strings.TrimSpace(in.TargetEnv) != "" {
		target, err := e.resolveReadTarget(ctx, &profRec, in.TargetEnv, "sap.transports.trackerGet")
		if err != nil {
			return nil, err
		}
		vp, resolvedEnv, writable = target.Profile, target.Env, writable && target.Env == policy.EnvDEV
		allowE070 = target.Env != policy.EnvPRD || target.Capabilities.SE16Read
		prdStmsAllowed = prdStmsAllowed && (target.Env != policy.EnvPRD || target.Capabilities.STMSStatus)
	}
	viewer := strings.ToUpper(strings.TrimSpace(vp.User))
	var (
		trRes   map[string]any
		trErr   error
		impHist *TransportImportHistoryResult
		wg      sync.WaitGroup
	)
	goRun(&wg, func() {
		trRes, trErr = e.sapBridge.ReadTool(ctx, vp, "sap_get_transport", map[string]any{"transport": key})
	})
	goRun(&wg, func() {
		if hist := e.fetchTransportImportHistory(ctx, vp, key, false); hist.Available {
			impHist = &hist
		}
	})
	wg.Wait()
	if trErr != nil {
		return nil, trErr
	}
	hdr := extractTransportDetailHeader(trRes, key)
	status, reqType := strings.ToUpper(firstNonEmptyStr(hdr.StatusRaw, "D")), hdr.ExplicitReqType
	if (reqType == "" || hdr.TargetSys == "") && allowE070 {
		if meta, ok := e.newCTSClient(vp).queryE070Meta(ctx, []string{hdr.Key})[hdr.Key]; ok {
			reqType, hdr.TargetSys = firstNonEmptyStr(reqType, meta.TRFunction), firstNonEmptyStr(hdr.TargetSys, meta.TargetSystem)
		}
	}
	reqType = firstNonEmptyStr(reqType, "K")
	tasks := []TransportTrackerTask{}
	for _, rt := range hdr.RawTasks {
		switch tv := rt.(type) {
		case string:
			if num := strings.ToUpper(strings.TrimSpace(tv)); num != "" {
				tasks = append(tasks, TransportTrackerTask{Number: num, Owner: hdr.Owner, Status: status})
			}
		case map[string]any:
			if num := mapUpper(tv, "number", "trkorr"); num != "" {
				tasks = append(tasks, TransportTrackerTask{
					Number: num, Owner: mapUpper(tv, "owner", "as4user", "user"),
					Status:      strings.ToUpper(firstNonEmptyStr(mapStr(tv, "status", "trstatus"), status)),
					Description: mapStr(tv, "description", "text", "as4text"),
				})
			}
		}
	}
	objects := []TransportTrackerObject{}
	for _, om := range extractMapRowsOrEmpty(trRes["objects"]) {
		objects = append(objects, TransportTrackerObject{
			PgmID: mapUpper(om, "pgmid", "pgmId"), Object: mapUpper(om, "object", "objectType"),
			ObjName: mapUpper(om, "objName", "obj_name", "name"), Description: mapStr(om, "description", "text"),
		})
	}
	return TransportTrackerGetResult{
		Viewer: viewer, Env: string(resolvedEnv), Writable: writable, Key: hdr.Key, Title: hdr.Description, Status: status,
		RequestType: reqType, RequestTypeLabel: requestTypeLabel(reqType), Owner: hdr.Owner,
		IsOwn: viewer != "" && strings.EqualFold(hdr.Owner, viewer), TargetSystem: hdr.TargetSys,
		UpdatedAt: hdr.ChangedAt, CreatedAt: hdr.CreatedAt, Tasks: tasks, Objects: objects,
		Route: buildTransportStmsRoute(&profRec, status, hdr.ChangedAt, impHist, true, prdStmsAllowed), ImportHistory: impHist,
	}, nil
}
func (e *Engine) rpcTransportsTrackerCreate(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	started := time.Now()
	in := decodeRPC[struct{ Scope, TargetEnv, Title, PackageName string }](raw)
	title := strings.TrimSpace(in.Title)
	if title == "" {
		return nil, errors.New("Укажите описание (title) нового транспортного запроса.")
	}
	vp, profRec, err := e.resolveTrackerScope(ctx, in.Scope)
	if err != nil {
		return nil, err
	}
	profInfo, profEnv := profileRecordToPolicyInfo(profRec), normalizeLandscapeProfile(profRec).PrimaryEnv()
	if !policy.IsValidEnvironment(string(profEnv)) {
		return nil, policy.NewLandscapeEnvUnknownError(profRec.ID, "sap_create_transport")
	}
	env := profEnv
	if strings.TrimSpace(in.TargetEnv) != "" {
		if env, _, err = parseTargetEnv(in.TargetEnv); err != nil {
			return nil, err
		}
	}
	eval := policy.EvaluateEnvPolicy(policy.DefaultEnvPolicy(), policy.EvalInput{Env: env, Profile: profInfo, Operation: "sap_create_transport"})
	creds := diagnostics.Credentials{User: vp.User, Password: vp.Password}
	recordAudit := func(d store.AuditEventDraft) {
		if e.audit != nil {
			d.Actor, d.Kind, d.Profile, d.Env = "human", "cts", profInfo, string(env)
			d.Tool, d.Operation, d.DurationMs = "sap.transports.trackerCreate", "sap_create_transport", float64(time.Since(started).Milliseconds())
			e.audit.Record(ctx, d, store.SanitizeOptions{Credentials: creds})
		}
	}
	if profEnv != policy.EnvDEV || env != policy.EnvDEV || eval.Decision == policy.DecisionDeny || profRec.ReadOnly || (profRec.AllowWrites != nil && !*profRec.AllowWrites) {
		deniedErr := &policy.PolicyDeniedError{
			SAPCode: "ENV_POLICY_DENIED", Env: env, PolicyDecision: policy.DecisionDeny,
			Message: fmt.Sprintf("Создание транспортных запросов запрещено политикой окружения для системы %s (%s). [ENV_POLICY_DENIED]", vp.System, env),
		}
		recordAudit(store.AuditEventDraft{Decision: string(policy.DecisionDeny), Outcome: "denied", ErrorCode: "ENV_POLICY_DENIED", ErrorMessage: deniedErr.Error()})
		return nil, deniedErr
	}
	opCtx := &operations.WorkspaceContext{Profile: &operations.ProfileConfig{
		ID: profRec.ID, Label: profRec.Label, System: profRec.System, Client: profRec.Client, BaseURL: profRec.BaseURL,
		Credentials: creds, UserFile: profRec.UserFile, PasswordFile: profRec.PasswordFile,
		AllowedNamespaces: profRec.AllowedNamespaces, Verification: profRec.Verification, Tier: profRec.Tier,
	}}
	createArgs := map[string]any{"text": title}
	setIfNonEmpty(createArgs, "packageName", strings.ToUpper(strings.TrimSpace(in.PackageName)))
	rawRes, execErr := e.sapBridge.Run(ctx, opCtx, "sap_create_transport", operations.SessionOptions{}, func(sctx context.Context, sess *operations.Session) (any, error) {
		return sess.Call(sctx, "sap_create_transport", createArgs)
	})
	if execErr != nil {
		recordAudit(store.AuditEventDraft{Decision: string(policy.DecisionAllow), Outcome: "error", ErrorMessage: execErr.Error()})
		return nil, execErr
	}
	resMap, _ := rawRes.(map[string]any)
	hdr, _ := resMap["header"].(map[string]any)
	number := strings.ToUpper(firstNonEmptyStr(mapStr(hdr, "trkorr"), mapStr(resMap, "number", "trkorr", "transport")))
	task := strings.ToUpper(firstNonEmptyStr(mapStr(resMap, "task"), mapStr(hdr, "task")))
	if task == "" {
		if rawTasks, ok := resMap["tasks"].([]any); ok && len(rawTasks) > 0 {
			switch tv := rawTasks[0].(type) {
			case string:
				task = strings.ToUpper(strings.TrimSpace(tv))
			case map[string]any:
				task = mapUpper(tv, "trkorr", "number")
			}
		}
	}
	recordAudit(store.AuditEventDraft{
		Target:     &store.AuditTarget{Type: "TRKORR", Name: number, Transport: number},
		CTSReceipt: &store.AuditCTSReceipt{Transport: number, Task: task, Status: "D"},
		Decision:   string(policy.DecisionAllow), Outcome: "ok",
	})
	return TransportTrackerCreateResult{Key: number, Title: title, Status: "D", Owner: strings.ToUpper(strings.TrimSpace(vp.User)), Task: task}, nil
}
