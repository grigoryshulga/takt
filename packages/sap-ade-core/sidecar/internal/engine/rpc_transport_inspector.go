package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/protocol"
)

const (
	defaultTransportSearchLimit = 50
	maxTransportSearchLimit     = 100
	maxABAPSQLTextLiteralLen    = 40
	maxSearchE070Rows           = 500
)

var (
	abapSafeUserRe        = regexp.MustCompile(`^[A-Z0-9_.@/-]{1,40}$`)
	abapSafeTrkorrPartRe  = regexp.MustCompile(`^[A-Z0-9]{1,20}$`)
	exactFullTransportRe  = regexp.MustCompile(`^[A-Z0-9]{3}K[0-9]{6}$`)
	controlCharsPatternRe = regexp.MustCompile(`[\x00-\x1f\x7f]`)
)

type TransportSearchParams struct {
	Scope                 string   `json:"scope,omitempty"`
	WorkspaceID           string   `json:"workspaceId,omitempty"`
	ProfileID             string   `json:"profileId,omitempty"`
	System                string   `json:"system,omitempty"`
	TargetEnv             string   `json:"targetEnv,omitempty"`
	Trkorr                string   `json:"trkorr,omitempty"`
	Trkorrs               []string `json:"trkorrs,omitempty"`
	Owner                 string   `json:"owner,omitempty"`
	Status                string   `json:"status,omitempty"`
	Type                  string   `json:"type,omitempty"`
	Query                 string   `json:"query,omitempty"`
	JiraKey               string   `json:"jiraKey,omitempty"`
	IncludeCopyTransports bool     `json:"includeCopyTransports,omitempty"`
	Limit                 int      `json:"limit,omitempty"`
	Cursor                string   `json:"cursor,omitempty"`
	Sort                  string   `json:"sort,omitempty"`
}
type TransportSearchItem struct {
	Trkorr           string `json:"trkorr"`
	Description      string `json:"description"`
	Owner            string `json:"owner"`
	Status           string `json:"status"`
	StatusCode       string `json:"statusCode"`
	Type             string `json:"type"`
	RequestType      string `json:"requestType"`
	RequestTypeLabel string `json:"requestTypeLabel"`
	TargetSystem     string `json:"targetSystem"`
	CreatedAt        string `json:"createdAt"`
	ChangedAt        string `json:"changedAt"`
	IsOwn            bool   `json:"isOwn"`
	HasOwnTask       bool   `json:"hasOwnTask"`
	TaskCount        int    `json:"taskCount"`
	ObjectCount      int    `json:"objectCount"`
}
type TransportSearchResult struct {
	Viewer     string                `json:"viewer"`
	Env        string                `json:"env"`
	Items      []TransportSearchItem `json:"items"`
	Total      int                   `json:"total"`
	NextCursor *string               `json:"nextCursor"`
	Truncated  bool                  `json:"truncated"`
	Degraded   bool                  `json:"degraded,omitempty"`
	Warnings   []string              `json:"warnings,omitempty"`
}
type TransportInspectParams struct {
	Scope       string `json:"scope,omitempty"`
	WorkspaceID string `json:"workspaceId,omitempty"`
	ProfileID   string `json:"profileId,omitempty"`
	System      string `json:"system,omitempty"`
	TargetEnv   string `json:"targetEnv,omitempty"`
	Trkorr      string `json:"trkorr,omitempty"`
	Key         string `json:"key,omitempty"`
	Transport   string `json:"transport,omitempty"`
	Refresh     bool   `json:"refresh,omitempty"`
	MaxObjects  int    `json:"maxObjects,omitempty"`
}
type TransportInspectObject struct {
	PgmID       string `json:"pgmid"`
	ObjectType  string `json:"objectType"`
	ObjectName  string `json:"objectName"`
	LockFlag    bool   `json:"lockFlag"`
	SapURI      string `json:"sapUri"`
	TaskTrkorr  string `json:"taskTrkorr"`
	Description string `json:"description"`
	Navigable   bool   `json:"navigable"`
}
type TransportInspectTask struct {
	Trkorr      string                   `json:"trkorr"`
	Owner       string                   `json:"owner"`
	Status      string                   `json:"status"`
	StatusCode  string                   `json:"statusCode"`
	Description string                   `json:"description"`
	IsOwn       bool                     `json:"isOwn"`
	ObjectCount int                      `json:"objectCount"`
	Objects     []TransportInspectObject `json:"objects"`
}
type TransportStmsStage struct {
	Env               string  `json:"env"`
	State             string  `json:"state"`
	RC                *int    `json:"rc"`
	ImportedAt        *string `json:"importedAt"`
	System            string  `json:"system"`
	Available         bool    `json:"available"`
	CapabilityBlocked bool    `json:"capabilityBlocked"`
	Note              string  `json:"note,omitempty"`
}
type TransportInspectResult struct {
	Viewer           string                        `json:"viewer"`
	Env              string                        `json:"env"`
	Writable         bool                          `json:"writable"`
	Trkorr           string                        `json:"trkorr"`
	Description      string                        `json:"description"`
	Owner            string                        `json:"owner"`
	Status           string                        `json:"status"`
	StatusCode       string                        `json:"statusCode"`
	Type             string                        `json:"type"`
	RequestType      string                        `json:"requestType"`
	RequestTypeLabel string                        `json:"requestTypeLabel"`
	TargetSystem     string                        `json:"targetSystem"`
	CreatedAt        string                        `json:"createdAt"`
	ChangedAt        string                        `json:"changedAt"`
	IsOwn            bool                          `json:"isOwn"`
	Tasks            []TransportInspectTask        `json:"tasks"`
	Objects          []TransportInspectObject      `json:"objects"`
	ObjectCount      int                           `json:"objectCount"`
	ObjectsTruncated bool                          `json:"objectsTruncated"`
	Route            []TransportStmsStage          `json:"route"`
	ImportHistory    *TransportImportHistoryResult `json:"importHistory"`
	Degraded         bool                          `json:"degraded,omitempty"`
	Warnings         []string                      `json:"warnings,omitempty"`
}

func escapeABAPSQLString(raw string, maxLen int) string {
	s := controlCharsPatternRe.ReplaceAllString(strings.TrimSpace(raw), "")
	if maxLen > 0 && len(s) > maxLen {
		s = s[:maxLen]
	}
	return strings.ReplaceAll(s, "'", "''")
}
func sanitizeABAPUser(raw string) (string, bool) {
	up := strings.ToUpper(strings.TrimSpace(raw))
	return up, abapSafeUserRe.MatchString(up)
}
func sanitizeABAPTrkorrPart(raw string) (string, bool) {
	up := strings.ToUpper(strings.TrimSpace(raw))
	return up, abapSafeTrkorrPartRe.MatchString(up)
}
func mergeInspectObject(dst *TransportInspectObject, src TransportInspectObject) {
	dst.LockFlag = dst.LockFlag || src.LockFlag
	dst.TaskTrkorr, dst.Description = firstNonEmptyStr(dst.TaskTrkorr, src.TaskTrkorr), firstNonEmptyStr(dst.Description, src.Description)
	if (dst.SapURI == "" && src.SapURI != "") || (!dst.Navigable && src.Navigable) {
		dst.SapURI, dst.Navigable = firstNonEmptyStr(src.SapURI, dst.SapURI), src.Navigable
	}
}
func upsertInspectObject(list *[]TransportInspectObject, seen map[string]int, obj TransportInspectObject, maxObjects int) bool {
	fKey := obj.PgmID + "|" + obj.ObjectType + "|" + obj.ObjectName
	if idx, ok := seen[fKey]; ok {
		mergeInspectObject(&(*list)[idx], obj)
		return false
	}
	if obj.ObjectType != "" && obj.ObjectName != "" {
		for _, ck := range []string{"||" + obj.ObjectName, "|" + obj.ObjectType + "|" + obj.ObjectName} {
			if idx, ok := seen[ck]; ok {
				delete(seen, ck)
				dst := &(*list)[idx]
				dst.PgmID, dst.ObjectType = obj.PgmID, obj.ObjectType
				if obj.SapURI != "" {
					dst.SapURI, dst.Navigable = obj.SapURI, obj.Navigable
				}
				mergeInspectObject(dst, obj)
				seen[fKey] = idx
				return false
			}
		}
	}
	if obj.ObjectName != "" && (obj.ObjectType == "" || obj.PgmID == "") {
		for i := range *list {
			ex := &(*list)[i]
			if ex.ObjectName == obj.ObjectName && ((obj.ObjectType == "" && ex.ObjectType != "") || (obj.PgmID == "" && obj.ObjectType != "" && ex.ObjectType == obj.ObjectType && ex.PgmID != "")) {
				mergeInspectObject(ex, obj)
				return false
			}
		}
	}
	if len(*list) >= maxObjects {
		return true
	}
	seen[fKey] = len(*list)
	*list = append(*list, obj)
	return false
}
func (e *Engine) resolveTransportTarget(ctx context.Context, scope, workspaceID, profileID, system, targetEnv string) (*ResolvedLandscapeTarget, *ProfileRecord, error) {
	var baseProf *ProfileRecord
	if strings.TrimSpace(scope) != "" && strings.TrimSpace(workspaceID) == "" && strings.TrimSpace(profileID) == "" && strings.TrimSpace(system) == "" {
		_, profRec, err := e.resolveTrackerScope(ctx, scope)
		if err != nil {
			return nil, nil, err
		}
		baseProf = &profRec
	} else {
		_, profRec, _, _, err := e.resolveProfileForRPCWithEnv(ctx, workspaceID, profileID, system, "", "")
		if err != nil {
			return nil, nil, err
		}
		baseProf = profRec
	}
	target, err := e.resolveLandscapeEnv(ctx, baseProf, targetEnv)
	if err != nil {
		return nil, nil, err
	}
	return target, target.ProfileRec, nil
}
func (e *Engine) rpcTransportsSearch(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	return e.searchTransports(ctx, decodeRPC[TransportSearchParams](raw))
}
func (e *Engine) searchTransports(ctx context.Context, in TransportSearchParams) (TransportSearchResult, error) {
	target, _, err := e.resolveTransportTarget(ctx, in.Scope, in.WorkspaceID, in.ProfileID, in.System, in.TargetEnv)
	if err != nil {
		return TransportSearchResult{}, err
	}
	vp, viewer := target.Profile, strings.ToUpper(strings.TrimSpace(target.Profile.User))
	allowSE16 := target.Env != policy.EnvPRD || target.Capabilities.SE16Read
	allowSTMS := (target.Env != policy.EnvPRD && target.Env != policy.EnvDevData) || target.Capabilities.STMSStatus
	if (target.Env == policy.EnvPRD || target.Env == policy.EnvDevData) && !allowSTMS && !allowSE16 {
		return TransportSearchResult{}, policy.AssertLandscapeReadAllowed(target.Env, target.Capabilities, "sap.transports.search")
	}
	var degraded bool
	var warnings []string
	limit, offset := clampLimit(in.Limit, defaultTransportSearchLimit, maxTransportSearchLimit), parseCursorOffset(in.Cursor)
	statuses := normalizeSearchStatusFilter(in.Status)
	typeFilter, ownerFilter := normalizeSearchTypeFilter(in.Type), ""
	switch rawOwner := strings.TrimSpace(in.Owner); strings.ToLower(rawOwner) {
	case "", "*":
	case "me", "@me":
		ownerFilter = viewer
	default:
		ownerFilter = strings.ToUpper(rawOwner)
	}
	trkorrFilter := strings.ToUpper(strings.TrimSpace(in.Trkorr))
	explicitTrkorrs, explicitSet := make([]string, 0, len(in.Trkorrs)+1), make(map[string]bool)
	for _, rawT := range in.Trkorrs {
		if t := strings.ToUpper(strings.TrimSpace(rawT)); canonical.IsValidTransport(t) && !explicitSet[t] {
			explicitSet[t], explicitTrkorrs = true, append(explicitTrkorrs, t)
		}
	}
	if trkorrFilter != "" && exactFullTransportRe.MatchString(trkorrFilter) && !explicitSet[trkorrFilter] {
		explicitSet[trkorrFilter], explicitTrkorrs = true, append(explicitTrkorrs, trkorrFilter)
	}
	jiraKey, query := strings.TrimSpace(in.JiraKey), strings.TrimSpace(in.Query)
	cts, cands := e.newCTSClient(vp), newCTSCandidateSet()
	var (
		wg       sync.WaitGroup
		errMu    sync.Mutex
		firstErr error
	)
	recordErr := func(rErr error) {
		if rErr != nil {
			errMu.Lock()
			if firstErr == nil {
				firstErr = rErr
			}
			errMu.Unlock()
		}
	}
	onRawRows := func(rows []map[string]any) { cands.mu.Lock(); cands.ingestRawRows(rows); cands.mu.Unlock() }
	onE070 := func(rows []e070HeaderRow) {
		if len(rows) > 0 {
			cands.mu.Lock()
			cands.ingestE070(rows)
			cands.mu.Unlock()
		}
	}
	spawnE070 := func(where string, maxRows int, trackErr bool) {
		goRun(&wg, func() {
			if rows, rErr := cts.queryE070(ctx, where, maxRows); rErr != nil {
				if trackErr {
					recordErr(rErr)
				}
			} else {
				onE070(rows)
			}
		})
	}
	if len(explicitTrkorrs) > 0 {
		if allowSTMS {
			sem := make(chan struct{}, 4)
			for _, trNum := range explicitTrkorrs {
				goRun(&wg, func() {
					sem <- struct{}{}
					defer func() { <-sem }()
					if row, rErr := cts.getTransportMergedRow(ctx, trNum); rErr != nil {
						recordErr(rErr)
					} else if row != nil {
						onRawRows([]map[string]any{row})
					}
				})
			}
		}
		if allowSE16 {
			goRun(&wg, func() { onE070(cts.queryE070ByCol(ctx, "TRKORR", explicitTrkorrs, e070EnrichChunkSize, 1)) })
		} else {
			degraded = true
			appendUniqueStr(&warnings, "SE16 table reads (E070/E07T) are disabled for PRD by profile capability; showing transport data from STMS/REST only.")
		}
		wg.Wait()
	} else {
		if allowSTMS {
			cts.spawnListByStatuses(ctx, &wg, statuses, onRawRows, recordErr)
			targetUser, ptUsers := firstNonEmptyStr(ownerFilter, viewer), make([]string, 0, 2)
			if targetUser != "" {
				ptUsers = append(ptUsers, targetUser)
			}
			if query != "" && ownerFilter == "" {
				if safeUser, ok := sanitizeABAPUser(query); ok && !strings.EqualFold(safeUser, targetUser) {
					ptUsers = append(ptUsers, safeUser)
				}
			}
			cts.spawnListByUsers(ctx, &wg, ptUsers, statuses, onRawRows)
			if qUp := strings.ToUpper(query); query != "" && ownerFilter == "" && exactFullTransportRe.MatchString(qUp) {
				goRun(&wg, func() {
					if row, rErr := cts.getTransportMergedRow(ctx, qUp); rErr == nil && row != nil {
						onRawRows([]map[string]any{row})
					}
				})
			}
		}
		if allowSE16 {
			baseClauses := []string{"STRKORR = ''"}
			if len(statuses) == 1 {
				baseClauses = append(baseClauses, fmt.Sprintf("TRSTATUS = '%s'", statuses[0]))
			}
			if len(typeFilter) == 1 {
				baseClauses = append(baseClauses, fmt.Sprintf("TRFUNCTION = '%s'", typeFilter))
			}
			withClause := func(extra ...string) string {
				return strings.Join(append(slices.Clone(baseClauses), extra...), " AND ")
			}
			var extra []string
			if ownerFilter != "" {
				if su, ok := sanitizeABAPUser(ownerFilter); ok {
					extra = append(extra, fmt.Sprintf("AS4USER = '%s'", su))
				}
			}
			if trkorrFilter != "" {
				if sp, ok := sanitizeABAPTrkorrPart(trkorrFilter); ok {
					extra = append(extra, fmt.Sprintf("TRKORR LIKE '%%%s%%'", sp))
				}
			}
			spawnE070(withClause(extra...), min(max(limit*4, 200), maxSearchE070Rows), true)
			fetchTasksForUser := func(u string) {
				goRun(&wg, func() {
					taskRows, rErr := cts.queryE070(ctx, fmt.Sprintf("STRKORR <> '' AND AS4USER = '%s'", u), 200)
					if rErr != nil || len(taskRows) == 0 {
						return
					}
					parentKeys := make([]string, 0, len(taskRows))
					for _, tr := range taskRows {
						if canonical.IsValidTransport(tr.ParentTrkorr) {
							parentKeys = append(parentKeys, tr.ParentTrkorr)
						}
					}
					if len(parentKeys) > 0 {
						parentRows := cts.queryE070ByCol(ctx, "TRKORR", parentKeys, e070EnrichChunkSize, 1)
						cands.mu.Lock()
						cands.ingestE070(parentRows)
						cands.ingestE070(taskRows)
						cands.mu.Unlock()
					}
				})
			}
			if ownerFilter != "" {
				if su, ok := sanitizeABAPUser(ownerFilter); ok {
					fetchTasksForUser(su)
				}
			}
			if query != "" && ownerFilter == "" {
				if qUp := strings.ToUpper(query); exactFullTransportRe.MatchString(qUp) {
					goRun(&wg, func() { onE070(cts.queryE070ByCol(ctx, "TRKORR", []string{qUp}, e070EnrichChunkSize, 1)) })
				}
				if su, ok := sanitizeABAPUser(query); ok {
					spawnE070(withClause(fmt.Sprintf("AS4USER = '%s'", su)), 200, false)
					fetchTasksForUser(su)
				}
				if sp, ok := sanitizeABAPTrkorrPart(query); ok && len(sp) >= 4 {
					spawnE070(withClause(fmt.Sprintf("TRKORR LIKE '%%%s%%'", sp)), 200, false)
				}
			}
			if safeText := escapeABAPSQLString(firstNonEmptyStr(jiraKey, query), maxABAPSQLTextLiteralLen); safeText != "" {
				lits := []string{safeText}
				if up := strings.ToUpper(safeText); up != safeText {
					lits = append(lits, up)
				}
				for _, lit := range lits {
					goRun(&wg, func() {
						rows, rErr := cts.queryTable(ctx, "E07T", "TRKORR,LANGU,AS4TEXT", fmt.Sprintf("AS4TEXT LIKE '%%%s%%'", lit), 200)
						if rErr != nil || len(rows) == 0 {
							return
						}
						textByTr, keys := make(map[string]string), make([]string, 0)
						for _, row := range rows {
							if tr := mapUpper(row, "TRKORR", "trkorr"); canonical.IsValidTransport(tr) && !hasKey(textByTr, tr) {
								textByTr[tr], keys = mapStr(row, "AS4TEXT", "as4text"), append(keys, tr)
							}
						}
						if len(keys) == 0 {
							return
						}
						hdrRows := cts.queryE070ByCol(ctx, "TRKORR", keys, e070EnrichChunkSize, 1)
						cands.mu.Lock()
						cands.ingestE070(hdrRows)
						for tr, txt := range textByTr {
							if c, ok := cands.items[tr]; ok && c.Description == "" && txt != "" {
								c.Description = txt
							}
						}
						cands.mu.Unlock()
					})
				}
			}
		} else {
			degraded = true
			appendUniqueStr(&warnings, "SE16 table reads (E070/E07T) are disabled for PRD by profile capability; foreign transport search may be incomplete.")
		}
		wg.Wait()
	}
	if len(cands.items) == 0 && firstErr != nil {
		return TransportSearchResult{}, firstErr
	}
	if allowSE16 && len(cands.items) > 0 {
		needDesc, allParents := make([]string, 0), make([]string, 0, len(cands.items))
		for tr, c := range cands.items {
			allParents = append(allParents, tr)
			if c.Description == "" {
				needDesc = append(needDesc, tr)
			}
		}
		var enrichWG sync.WaitGroup
		var descMap map[string]string
		var childRows []e070HeaderRow
		if len(needDesc) > 0 {
			goRun(&enrichWG, func() { descMap = cts.queryE07TDescriptions(ctx, needDesc) })
		}
		goRun(&enrichWG, func() { childRows = cts.queryE070ByCol(ctx, "STRKORR", allParents, e071EnrichChunkSize, 10) })
		enrichWG.Wait()
		for tr, txt := range descMap {
			if c, ok := cands.items[tr]; ok && c.Description == "" && txt != "" {
				c.Description = txt
			}
		}
		cands.ingestE070(childRows)
	}
	jiraLower, queryLower := strings.ToLower(jiraKey), strings.ToLower(query)
	filtered := make([]TransportSearchItem, 0, len(cands.items))
	for _, c := range cands.items {
		if (len(explicitSet) > 0 && !explicitSet[c.Trkorr]) || (trkorrFilter != "" && !strings.Contains(c.Trkorr, trkorrFilter)) ||
			!slices.Contains(statuses, c.StatusCode) || (typeFilter != "" && !strings.EqualFold(c.RequestType, typeFilter)) {
			continue
		}
		allowCopy := in.IncludeCopyTransports || len(explicitSet) > 0 || trkorrFilter != "" || typeFilter == "T" || QueryAllowsCopyTransport(query, c.Trkorr)
		if IsCopyTransport(c.RequestType, c.Description) && !allowCopy {
			continue
		}
		if ownerFilter != "" && !strings.EqualFold(c.Owner, ownerFilter) && !c.TaskOwners[ownerFilter] {
			continue
		}
		if jiraLower != "" && !strings.Contains(strings.ToLower(c.Description), jiraLower) {
			continue
		}
		if queryLower != "" {
			var hb strings.Builder
			hb.WriteString(c.Trkorr + " " + c.Description + " " + c.Owner + " " + c.TargetSystem)
			for taskOwner := range c.TaskOwners {
				hb.WriteByte(' ')
				hb.WriteString(taskOwner)
			}
			haystack := strings.ToLower(hb.String())
			if strings.EqualFold(c.RequestType, "T") {
				haystack += " copy " + strings.ToLower(requestTypeLabel(c.RequestType))
			}
			if !strings.Contains(haystack, queryLower) {
				continue
			}
		}
		filtered = append(filtered, TransportSearchItem{
			Trkorr: c.Trkorr, Description: c.Description, Owner: c.Owner, Status: c.StatusLabel, StatusCode: c.StatusCode,
			Type: normalizeTransportTypeSlug(c.RequestType), RequestType: c.RequestType,
			RequestTypeLabel: requestTypeLabel(c.RequestType), TargetSystem: c.TargetSystem,
			CreatedAt: c.CreatedAt, ChangedAt: c.ChangedAt,
			IsOwn: viewer != "" && strings.EqualFold(c.Owner, viewer), HasOwnTask: viewer != "" && c.TaskOwners[viewer],
			TaskCount: max(c.TaskCount, len(c.TaskNums)), ObjectCount: c.ObjectCount,
		})
	}
	asc := strings.EqualFold(strings.TrimSpace(in.Sort), "asc") || strings.EqualFold(strings.TrimSpace(in.Sort), "updated_asc")
	sort.Slice(filtered, func(i, j int) bool {
		if filtered[i].ChangedAt != filtered[j].ChangedAt {
			return (filtered[i].ChangedAt < filtered[j].ChangedAt) == asc
		}
		return (filtered[i].Trkorr < filtered[j].Trkorr) == asc
	})
	page, nextCursor, truncated := paginateSlice(filtered, offset, limit)
	return TransportSearchResult{
		Viewer: viewer, Env: string(target.Env), Items: page, Total: len(filtered),
		NextCursor: nextCursor, Truncated: truncated, Degraded: degraded, Warnings: warnings,
	}, nil
}
func (e *Engine) rpcTransportsInspect(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	return e.inspectTransport(ctx, decodeRPC[TransportInspectParams](raw))
}
func parseInspectObjectMap(om map[string]any, taskTrkorr string) TransportInspectObject {
	rawName := firstNonEmptyStr(strFromMap(om, "objName"), strFromMap(om, "obj_name"), strFromMap(om, "OBJ_NAME"), strFromMap(om, "objectName"), strFromMap(om, "name"), strFromMap(om, "NAME"))
	objT := normalizeTransportObjectType(mapStr(om, "object", "OBJECT", "objectType", "type", "TYPE"))
	pgm := defaultTransportPgmID(mapStr(om, "pgmid", "pgmId", "PGMID"), objT)
	uri, nav := BuildTransportObjectSapURI(pgm, objT, rawName)
	return TransportInspectObject{
		PgmID: pgm, ObjectType: objT, ObjectName: strings.TrimSpace(rawName),
		LockFlag: parseLockFlag(om), SapURI: uri, TaskTrkorr: taskTrkorr,
		Description: mapStr(om, "description", "text"), Navigable: nav,
	}
}
func (e *Engine) inspectTransport(ctx context.Context, in TransportInspectParams) (TransportInspectResult, error) {
	trkorr := strings.ToUpper(firstNonEmptyStr(in.Trkorr, in.Key, in.Transport))
	if !canonical.IsValidTransport(trkorr) {
		return TransportInspectResult{}, errors.New("Укажите корректный номер транспортного запроса SAP.")
	}
	target, profRec, err := e.resolveTransportTarget(ctx, in.Scope, in.WorkspaceID, in.ProfileID, in.System, in.TargetEnv)
	if err != nil {
		return TransportInspectResult{}, err
	}
	vp, viewer, writable := target.Profile, strings.ToUpper(strings.TrimSpace(target.Profile.User)), false
	if profRec != nil && target.Env == policy.EnvDEV {
		_, writable = isTrackerProfileWritable(*profRec)
	}
	maxObjects := clampLimit(in.MaxObjects, defaultInspectMaxObjs, maxInspectMaxObjs)
	allowSE16 := target.Env != policy.EnvPRD || target.Capabilities.SE16Read
	stmsAllowedForTarget := (target.Env != policy.EnvPRD && target.Env != policy.EnvDevData) || target.Capabilities.STMSStatus
	prdStmsAllowed := target.Env != policy.EnvPRD || target.Capabilities.STMSStatus
	if prdStmsAllowed && profRec != nil {
		if _, hasPRD := profRec.Environment(policy.EnvPRD); hasPRD {
			prdStmsAllowed = profRec.EffectiveCapabilities(policy.EnvPRD).STMSStatus
		}
	}
	var degraded bool
	var warnings []string
	var (
		trRes   map[string]any
		trErr   error
		impHist *TransportImportHistoryResult
		wg      sync.WaitGroup
	)
	goRun(&wg, func() {
		trRes, trErr = e.sapBridge.ReadTool(ctx, vp, "sap_get_transport", map[string]any{"transport": trkorr})
	})
	if stmsAllowedForTarget {
		goRun(&wg, func() {
			cp := e.fetchTransportImportHistory(ctx, vp, trkorr, in.Refresh)
			if !prdStmsAllowed && len(cp.Systems) > 0 {
				cp.Systems = slices.DeleteFunc(slices.Clone(cp.Systems), func(s TransportImportHistorySystem) bool {
					return normalizeStageEnv(s.Role, s.System) == policy.EnvPRD
				})
			}
			if cp.Available {
				impHist = &cp
			}
		})
	} else {
		degraded = true
		appendUniqueStr(&warnings, "STMS import history is disabled for PRD by profile capability.")
	}
	wg.Wait()

	hdr := ctsDetailHeader{Key: trkorr}
	type taskBuilder struct {
		trkorr, owner, statusCode, statusLabel, description string
		objects                                             []TransportInspectObject
		objSeen                                             map[string]int
	}
	taskOrder, taskMap := make([]string, 0), make(map[string]*taskBuilder)
	ensureTask := func(num, tOwner, tStatus, tDesc string) *taskBuilder {
		tNum := strings.ToUpper(strings.TrimSpace(num))
		if !canonical.IsValidTransport(tNum) || tNum == trkorr {
			return nil
		}
		stCode, stLabel := normalizeTransportStatusCode(tStatus)
		tb, ok := taskMap[tNum]
		if !ok {
			tb = &taskBuilder{
				trkorr: tNum, owner: strings.ToUpper(strings.TrimSpace(tOwner)), statusCode: stCode, statusLabel: stLabel,
				description: strings.TrimSpace(tDesc), objects: []TransportInspectObject{}, objSeen: make(map[string]int),
			}
			taskMap[tNum], taskOrder = tb, append(taskOrder, tNum)
			return tb
		}
		tb.owner, tb.description = firstNonEmptyStr(tb.owner, strings.ToUpper(strings.TrimSpace(tOwner))), firstNonEmptyStr(tb.description, strings.TrimSpace(tDesc))
		if strings.TrimSpace(tStatus) != "" {
			tb.statusCode, tb.statusLabel = stCode, stLabel
		}
		return tb
	}
	flatObjects, flatSeen, objectsTruncated := make([]TransportInspectObject, 0), make(map[string]int), false
	addObject := func(obj TransportInspectObject) {
		obj.ObjectType = normalizeTransportObjectType(obj.ObjectType)
		obj.PgmID = defaultTransportPgmID(obj.PgmID, obj.ObjectType)
		obj.ObjectName, obj.TaskTrkorr = strings.ToUpper(strings.TrimSpace(obj.ObjectName)), strings.ToUpper(strings.TrimSpace(obj.TaskTrkorr))
		if obj.ObjectType == "" && obj.ObjectName == "" {
			return
		}
		if obj.SapURI == "" {
			obj.SapURI, obj.Navigable = BuildTransportObjectSapURI(obj.PgmID, obj.ObjectType, obj.ObjectName)
		}
		if tb, ok := taskMap[obj.TaskTrkorr]; ok && obj.TaskTrkorr != "" && upsertInspectObject(&tb.objects, tb.objSeen, obj, maxObjects) {
			objectsTruncated = true
		}
		if upsertInspectObject(&flatObjects, flatSeen, obj, maxObjects) {
			objectsTruncated = true
		}
	}
	if trErr == nil && trRes != nil {
		hdr = extractTransportDetailHeader(trRes, trkorr)
		for _, rt := range hdr.RawTasks {
			switch tv := rt.(type) {
			case string:
				ensureTask(tv, hdr.Owner, hdr.StatusRaw, "")
			case map[string]any:
				if tb := ensureTask(mapStr(tv, "trkorr", "number"), mapStr(tv, "owner", "as4user", "user"), firstNonEmptyStr(mapStr(tv, "status", "trstatus"), hdr.StatusRaw), mapStr(tv, "description", "text", "as4text")); tb != nil {
					for _, om := range extractMapRowsOrEmpty(tv["objects"]) {
						addObject(parseInspectObjectMap(om, tb.trkorr))
					}
				}
			}
		}
		for _, om := range extractMapRowsOrEmpty(trRes["objects"]) {
			taskTr := mapStr(om, "taskTrkorr", "trkorr", "task")
			if strings.EqualFold(taskTr, hdr.Key) {
				taskTr = ""
			}
			addObject(parseInspectObjectMap(om, taskTr))
		}
	}
	e070FoundParent := false
	if allowSE16 {
		cts := e.newCTSClient(vp)
		if rows, eErr := cts.queryE070(ctx, fmt.Sprintf("TRKORR = '%s' OR STRKORR = '%s'", trkorr, trkorr), 200); eErr == nil {
			for _, row := range rows {
				if row.Trkorr == trkorr {
					e070FoundParent = true
					hdr.Owner, hdr.StatusRaw, hdr.ExplicitReqType = firstNonEmptyStr(hdr.Owner, row.Owner), firstNonEmptyStr(hdr.StatusRaw, row.TRStatus), firstNonEmptyStr(hdr.ExplicitReqType, row.TRFunction)
					hdr.TargetSys, hdr.ChangedAt, hdr.CreatedAt = firstNonEmptyStr(hdr.TargetSys, row.TargetSystem), firstNonEmptyStr(hdr.ChangedAt, row.UpdatedAt), firstNonEmptyStr(hdr.CreatedAt, row.UpdatedAt)
				} else if row.ParentTrkorr == trkorr {
					ensureTask(row.Trkorr, row.Owner, row.TRStatus, "")
				}
			}
		}
		allKeys := append([]string{trkorr}, taskOrder...)
		var enrichWG sync.WaitGroup
		var descMap map[string]string
		var e071Rows []e071ObjectRow
		var e071Tr bool
		goRun(&enrichWG, func() { descMap = cts.queryE07TDescriptions(ctx, allKeys) })
		goRun(&enrichWG, func() { e071Rows, e071Tr = cts.queryE071Objects(ctx, allKeys, maxObjects) })
		enrichWG.Wait()
		hdr.Description = firstNonEmptyStr(hdr.Description, descMap[trkorr])
		for _, tNum := range taskOrder {
			if tb := taskMap[tNum]; tb != nil {
				tb.description = firstNonEmptyStr(tb.description, descMap[tNum])
			}
		}
		objectsTruncated = objectsTruncated || e071Tr
		for _, row := range e071Rows {
			taskTr := row.Trkorr
			if taskTr == trkorr {
				taskTr = ""
			}
			uri, nav := BuildTransportObjectSapURI(row.PgmID, row.ObjectType, row.ObjectName)
			addObject(TransportInspectObject{PgmID: row.PgmID, ObjectType: row.ObjectType, ObjectName: strings.TrimSpace(row.ObjectName), LockFlag: row.LockFlag, SapURI: uri, TaskTrkorr: taskTr, Navigable: nav})
		}
	} else {
		degraded = true
		appendUniqueStr(&warnings, "SE16 table reads (E070/E07T/E071) are disabled for PRD by profile capability; task-level objects and lock flags may be incomplete.")
	}
	if trErr != nil && !e070FoundParent {
		return TransportInspectResult{}, trErr
	}
	reqType := firstNonEmptyStr(hdr.ExplicitReqType, "K")
	statusCode, statusLabel := normalizeTransportStatusCode(hdr.StatusRaw)
	sort.Strings(taskOrder)
	tasks := make([]TransportInspectTask, len(taskOrder))
	for i, tNum := range taskOrder {
		tb := taskMap[tNum]
		tasks[i] = TransportInspectTask{
			Trkorr: tb.trkorr, Owner: tb.owner, Status: tb.statusLabel, StatusCode: tb.statusCode,
			Description: tb.description, IsOwn: viewer != "" && strings.EqualFold(tb.owner, viewer),
			ObjectCount: len(tb.objects), Objects: tb.objects,
		}
	}
	return TransportInspectResult{
		Viewer: viewer, Env: string(target.Env), Writable: writable,
		Trkorr: hdr.Key, Description: hdr.Description, Owner: hdr.Owner, Status: statusLabel, StatusCode: statusCode,
		Type: normalizeTransportTypeSlug(reqType), RequestType: reqType, RequestTypeLabel: requestTypeLabel(reqType),
		TargetSystem: hdr.TargetSys, CreatedAt: hdr.CreatedAt, ChangedAt: hdr.ChangedAt,
		IsOwn: viewer != "" && strings.EqualFold(hdr.Owner, viewer),
		Tasks: tasks, Objects: flatObjects, ObjectCount: len(flatObjects), ObjectsTruncated: objectsTruncated,
		Route:         buildTransportStmsRoute(profRec, statusCode, hdr.ChangedAt, impHist, stmsAllowedForTarget, prdStmsAllowed),
		ImportHistory: impHist, Degraded: degraded, Warnings: warnings,
	}, nil
}
