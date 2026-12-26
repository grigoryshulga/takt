package views

import (
	"context"
	"encoding/json"
	"math"
	"net/url"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/store"
)

const SapAdeTransportMetaPrefix = "sap-ade-transport-meta-"

func TransportMetaKey(workspaceID string) string { return SapAdeTransportMetaPrefix + workspaceID }

type (
	SidebarTransportSummary struct {
		Trkorr      string `json:"trkorr"`
		Status      string `json:"status"`
		Description string `json:"description"`
		ObjectCount int    `json:"objectCount"`
		IsPrimary   bool   `json:"isPrimary"`
	}
	SidebarBindingSummary struct {
		WorkspaceID      string                    `json:"workspaceId"`
		WorktreePath     string                    `json:"worktreePath"`
		ThreadID         string                    `json:"threadId,omitempty"`
		ProfileID        string                    `json:"profileId"`
		ProfileLabel     string                    `json:"profileLabel"`
		SystemID         string                    `json:"systemId"`
		Client           string                    `json:"client"`
		EnvironmentTone  string                    `json:"environmentTone"`
		ReadOnly         bool                      `json:"readOnly"`
		Transports       []SidebarTransportSummary `json:"transports"`
		PendingApprovals int                       `json:"pendingApprovals"`
		CollisionCount   int                       `json:"collisionCount"`
		CollisionTargets []string                  `json:"collisionTargets"`
	}
	BindingsSummaryMap         map[string]SidebarBindingSummary
	CollectBindingsSummaryDeps struct {
		ListWorkspaces         func(ctx context.Context) ([]Workspace, error)
		SettingsAll            func(ctx context.Context) (map[string]json.RawMessage, error)
		Storage                store.KVStore
		CanonicalWorkspacePath func(string) string
		PreferredThreadID      string
	}
)

var (
	bindingPrdPattern     = regexp.MustCompile(`(?i)(?:^|[\s\-_./])(prd|prod|production|прод)(?:$|[\s\-_./])`)
	bindingTestPattern    = regexp.MustCompile(`(?i)(?:^|[\s\-_./])(qas|qa|qual|test|tst|stg|staging|uat|preprod|тест)(?:$|[\s\-_./])`)
	bindingDevPattern     = regexp.MustCompile(`(?i)(?:^|[\s\-_./])(dev|development|sandbox|sbx|разраб|разработка)(?:$|[\s\-_./])`)
	bindingPrdHintPattern = regexp.MustCompile(`(?i)(?:prod|production|прод|live|боевой)`)
	bindingPrdSysPattern  = regexp.MustCompile(`(?i)^[A-Z0-9]{2}P$`)
	bindingPrdDigitSid    = regexp.MustCompile(`(?i)^(?:[A-Z][0-9]P|[A-Z]P[0-9]|P[0-9]{2})$`)
	bindingTestDigitSid   = regexp.MustCompile(`(?i)^(?:[A-Z][0-9][QT]|[A-Z][QT][0-9]|[QT][0-9]{2})$`)
	bindingDevDigitSid    = regexp.MustCompile(`(?i)^(?:[A-Z][0-9]D|[A-Z]D[0-9]|D[0-9]{2})$`)
	whitespaceCollapseRe  = regexp.MustCompile(`\s+`)
	explicitEnvTones      = map[string]string{"DEV": "dev", "TEST": "test", "QAS": "test", "PRD": "prd", "PROD": "prd"}
)

func ClassifySapEnvironmentTone(profile map[string]any) string {
	for _, f := range []string{"env", "environment", "tier", "defaultEnv"} {
		if up := strings.ToUpper(strings.TrimSpace(strVal(profile, f))); up != "" {
			return firstNonEmptyStr(explicitEnvTones[up], "neutral")
		}
	}
	sys := strings.TrimSpace(strVal(profile, "system"))
	combined := strings.TrimSpace(strVal(profile, "label") + " " + strVal(profile, "name") + " " + sys)
	switch {
	case bindingPrdPattern.MatchString(combined) || bindingPrdDigitSid.MatchString(sys) || (bindingPrdSysPattern.MatchString(sys) && bindingPrdHintPattern.MatchString(combined)):
		return "prd"
	case bindingTestPattern.MatchString(combined) || bindingTestDigitSid.MatchString(sys):
		return "test"
	case bindingDevPattern.MatchString(combined) || bindingDevDigitSid.MatchString(sys):
		return "dev"
	}
	return "neutral"
}
func normalizeSummaryBaseURL(raw string) string {
	t := strings.TrimSpace(raw)
	if u, err := url.Parse(t); t != "" && err == nil && u.Scheme != "" && u.Host != "" {
		return strings.ToLower(u.Scheme) + "://" + strings.ToLower(u.Host) + strings.TrimRight(u.Path, "/")
	}
	return strings.ToLower(strings.TrimRight(t, "/"))
}
func normalizeSummaryTransportStatus(val any) string {
	if s, ok := val.(string); ok {
		switch strings.ToUpper(strings.TrimSpace(s)) {
		case "R", "RELEASED":
			return "R"
		case "UNKNOWN":
			return "unknown"
		}
	}
	return "D"
}
func normalizeSummaryObjectTarget(raw string) string {
	t := strings.TrimSpace(raw)
	if t == "" {
		return ""
	}
	if typ, name, ok := strings.Cut(t, ":"); ok && typ != "" {
		if name = strings.TrimSpace(name); name != "" {
			return strings.ToUpper(strings.TrimSpace(typ)) + " " + strings.ToUpper(name)
		}
		return ""
	}
	return strings.ToUpper(whitespaceCollapseRe.ReplaceAllString(t, " "))
}
func extractProfilesMap(sources ...any) map[string]map[string]any {
	out := make(map[string]map[string]any)
	for _, v := range sources {
		switch s := v.(type) {
		case map[string]any:
			for id, item := range s {
				if pm, ok := item.(map[string]any); ok {
					rid := firstNonEmptyStr(strVal(pm, "id"), id)
					cp := shallowCopyMap(pm, 1)
					cp["id"] = rid
					out[rid] = cp
				}
			}
		case []any:
			for _, item := range s {
				if pm, ok := item.(map[string]any); ok && strVal(pm, "id") != "" {
					out[strVal(pm, "id")] = pm
				}
			}
		}
	}
	return out
}
func parseNonNegativeInt(v any) (int, bool) {
	if i, ok := parseExactInt(v, false); ok {
		return max(0, i), true
	}
	if f, ok := v.(float64); ok && !math.IsNaN(f) && !math.IsInf(f, 0) {
		return max(0, int(math.Trunc(f))), true
	}
	return 0, false
}
func decodeKVJSON(ctx context.Context, kv store.KVStore, key string) any {
	if raw, ok, err := kv.Get(ctx, key); err == nil && ok && len(raw) > 0 {
		var val any
		if json.Unmarshal(raw, &val) == nil {
			return val
		}
	}
	return nil
}

func CollectBindingsSummary(ctx context.Context, deps CollectBindingsSummaryDeps) (BindingsSummaryMap, error) {
	workspaces, err := deps.ListWorkspaces(ctx)
	if err != nil {
		return nil, err
	}
	canonicalPath := deps.CanonicalWorkspacePath
	if canonicalPath == nil {
		canonicalPath = func(p string) string { return filepath.Clean(strings.TrimSpace(p)) }
	}
	settingsAll := make(map[string]any)
	if deps.SettingsAll != nil {
		if rawSettings, err := deps.SettingsAll(ctx); err == nil {
			for k, raw := range rawSettings {
				var v any
				if json.Unmarshal(raw, &v) == nil {
					settingsAll[k] = v
				}
			}
		}
	}
	allKeys, err := deps.Storage.Keys(ctx)
	if err != nil {
		return nil, err
	}
	keySet := make(map[string]bool, len(allKeys))
	var threadBindingKeys []string
	for _, k := range allKeys {
		keySet[k] = true
		if strings.HasPrefix(k, canonical.ThreadBindingKeyPrefix) {
			threadBindingKeys = append(threadBindingKeys, k)
		}
	}
	var sapSettingsProfiles any
	if keySet["sap-settings"] {
		if m, ok := decodeKVJSON(ctx, deps.Storage, "sap-settings").(map[string]any); ok {
			sapSettingsProfiles = m["profiles"]
		}
	}
	profilesByID := extractProfilesMap(sapSettingsProfiles, settingsAll["profiles"])

	type tbEntry struct {
		threadID, profileID, routeKey string
		updatedAt                     time.Time
		hasTime                       bool
		activeCtx, merged             map[string]any
	}
	entriesByWS := make(map[string][]tbEntry)
	for _, k := range threadBindingKeys {
		rec, ok := decodeKVJSON(ctx, deps.Storage, k).(map[string]any)
		profileID := strings.TrimSpace(strVal(rec, "profileId"))
		if !ok || boolVal(rec, "detached") || profileID == "" {
			continue
		}
		envKey := strings.ToUpper(strings.TrimSpace(strVal(rec, "activeEnv")))
		activeCtx := mapVal(mapVal(rec, "contexts"), profileID+"|"+strVal(rec, "routeFingerprint")+"|"+envKey)
		wsID := firstNonEmptyStr(strVal(activeCtx, "workspaceId"), strVal(rec, "originWorkspaceId"))
		if wsID == "" {
			continue
		}
		merged := shallowCopyMap(mapVal(activeCtx, "profile"), 8)
		for pk, pv := range profilesByID[profileID] {
			merged[pk] = pv
		}
		if envKey != "" {
			merged["tier"] = envKey
			if envMap := mapVal(mapVal(merged, "environments"), envKey); envMap != nil {
				for _, f := range []string{"system", "client", "baseUrl"} {
					if v := strVal(envMap, f); strings.TrimSpace(v) != "" {
						merged[f] = v
					}
				}
				if aw, ok := boolField(mapVal(envMap, "capabilities"), "allowWrites"); ok {
					merged["allowWrites"] = aw
				} else if envKey == "PRD" || envKey == "TEST" {
					merged["allowWrites"] = false
				}
			}
		}
		ts, hasTime := parseTimestampRFC3339(strVal(rec, "updatedAt"))
		routeKey := strings.ToUpper(strings.TrimSpace(strVal(merged, "system"))) + "|" + strings.TrimSpace(strVal(merged, "client")) + "|" + normalizeSummaryBaseURL(strVal(merged, "baseUrl"))
		entriesByWS[wsID] = append(entriesByWS[wsID], tbEntry{strings.TrimSpace(strVal(rec, "threadId")), profileID, routeKey, ts, hasTime, activeCtx, merged})
	}

	preferredThread := strings.TrimSpace(deps.PreferredThreadID)
	type boundDraft struct {
		ws                     Workspace
		worktreePath, routeKey string
		targets                map[string]bool
		base                   SidebarBindingSummary
	}
	drafts, ownersByRouteTarget := make([]boundDraft, 0, len(workspaces)), make(map[[2]string]map[string]bool)
	for _, ws := range workspaces {
		wsEntries := entriesByWS[ws.ID]
		if ws.Path == "" || len(wsEntries) == 0 {
			continue
		}
		sort.SliceStable(wsEntries, func(i, j int) bool {
			a, b := wsEntries[i], wsEntries[j]
			if preferredThread != "" && (a.threadID == preferredThread) != (b.threadID == preferredThread) {
				return a.threadID == preferredThread
			}
			if a.hasTime != b.hasTime {
				return a.hasTime
			}
			if a.hasTime && !a.updatedAt.Equal(b.updatedAt) {
				return a.updatedAt.After(b.updatedAt)
			}
			return a.threadID < b.threadID
		})
		primary := wsEntries[0]
		mp := primary.merged
		allowWrites, hasAW := boolField(mp, "allowWrites")
		var adapterMeta map[string]any
		if mk := TransportMetaKey(ws.ID); keySet[mk] {
			adapterMeta, _ = decodeKVJSON(ctx, deps.Storage, mk).(map[string]any)
		}
		baselineCountByTr, targets, seenTr, savedTrMeta := make(map[string]int), make(map[string]bool), make(map[string]bool), make(map[string]any)
		var orderedTrkorrs []string
		for _, entry := range wsEntries {
			if entry.activeCtx == nil || entry.routeKey != primary.routeKey {
				continue
			}
			for trKey, trVal := range mapVal(entry.activeCtx, "transportMeta") {
				if _, exists := savedTrMeta[trKey]; !exists {
					savedTrMeta[trKey] = trVal
				}
			}
			for bKey, bVal := range mapVal(entry.activeCtx, "baselines") {
				if norm := normalizeSummaryObjectTarget(bKey); norm != "" {
					targets[norm] = true
				}
				if bm, ok := bVal.(map[string]any); ok {
					if trUp := strings.ToUpper(strings.TrimSpace(strVal(bm, "transport"))); trUp != "" {
						baselineCountByTr[trUp]++
					}
				}
			}
			for _, raw := range sliceVal(entry.activeCtx, "transports") {
				if s, ok := raw.(string); ok {
					if t := strings.ToUpper(strings.TrimSpace(s)); t != "" && !seenTr[t] {
						seenTr[t], orderedTrkorrs = true, append(orderedTrkorrs, t)
					}
				}
			}
		}
		transports := make([]SidebarTransportSummary, 0, len(orderedTrkorrs))
		for idx, tr := range orderedTrkorrs {
			metaA, metaS := mapVal(adapterMeta, tr), mapVal(savedTrMeta, tr)
			desc, status, objCount := firstNonEmptyStr(strVal(metaA, "description"), strVal(metaS, "description")), "D", baselineCountByTr[tr]
			if metaA != nil && metaA["status"] != nil {
				status = normalizeSummaryTransportStatus(metaA["status"])
			} else if metaS != nil && metaS["status"] != nil {
				status = normalizeSummaryTransportStatus(metaS["status"])
			}
			if c, ok := parseNonNegativeInt(metaA["objectCount"]); ok {
				objCount = c
			} else if c, ok := parseNonNegativeInt(metaS["objectCount"]); ok {
				objCount = c
			}
			transports = append(transports, SidebarTransportSummary{tr, status, desc, objCount, idx == 0})
		}
		if ws.Kind == "worktree" {
			for t := range targets {
				rk := [2]string{primary.routeKey, t}
				if ownersByRouteTarget[rk] == nil {
					ownersByRouteTarget[rk] = make(map[string]bool)
				}
				ownersByRouteTarget[rk][ws.ID] = true
			}
		}
		wtPath := canonicalPath(ws.Path)
		drafts = append(drafts, boundDraft{
			ws, wtPath, primary.routeKey, targets,
			SidebarBindingSummary{
				WorkspaceID: ws.ID, WorktreePath: wtPath, ThreadID: primary.threadID, ProfileID: primary.profileID,
				ProfileLabel: firstNonEmptyStr(strVal(mp, "name"), strVal(mp, "label"), primary.profileID),
				SystemID:     strings.ToUpper(strings.TrimSpace(strVal(mp, "system"))), Client: strings.TrimSpace(strVal(mp, "client")),
				EnvironmentTone: ClassifySapEnvironmentTone(mp), ReadOnly: boolVal(mp, "readOnly") || (hasAW && !allowWrites),
				Transports: transports,
			},
		})
	}
	result := make(BindingsSummaryMap, len(drafts))
	for _, d := range drafts {
		colliding := make([]string, 0)
		if d.ws.Kind == "worktree" {
			for t := range d.targets {
				if len(ownersByRouteTarget[[2]string{d.routeKey, t}]) > 1 {
					colliding = append(colliding, t)
				}
			}
		}
		sort.Strings(colliding)
		s := d.base
		s.CollisionCount, s.CollisionTargets = len(colliding), colliding[:min(len(colliding), 10)]
		result[d.worktreePath] = s
	}
	return result, nil
}
