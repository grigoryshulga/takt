package engine

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"sync"
	"time"

	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/store"
	"sap-ade-sidecar/internal/views"
)

const defaultImportHistoryTTL = 5 * time.Minute

type TransportImportHistoryStep struct {
	Step        string `json:"step"`
	Description string `json:"description"`
	RC          *int   `json:"rc"`
	Timestamp   string `json:"timestamp"`
}
type TransportImportHistorySystem struct {
	System         string                       `json:"system"`
	Role           string                       `json:"role"`
	Status         string                       `json:"status"`
	MaxRC          *int                         `json:"maxRc"`
	LastImportedAt string                       `json:"lastImportedAt"`
	Steps          []TransportImportHistoryStep `json:"steps"`
}
type TransportImportHistoryResult struct {
	Transport string                         `json:"transport"`
	Available bool                           `json:"available"`
	Local     bool                           `json:"local"`
	CachedAt  string                         `json:"cachedAt"`
	Error     *string                        `json:"error"`
	Systems   []TransportImportHistorySystem `json:"systems"`
}

type (
	importHistoryCacheKey   struct{ baseURL, system, principalDigest, transport string }
	importHistoryCacheEntry struct {
		result    TransportImportHistoryResult
		expiresAt time.Time
	}
	importHistoryInFlight struct {
		done   chan struct{}
		result TransportImportHistoryResult
		err    error
	}
	importHistoryCache struct {
		mu       sync.Mutex
		ttl      time.Duration
		now      func() time.Time
		entries  map[importHistoryCacheKey]importHistoryCacheEntry
		inFlight map[importHistoryCacheKey]*importHistoryInFlight
		gen      uint64
	}
)

func newImportHistoryCache() *importHistoryCache {
	return &importHistoryCache{
		ttl: defaultImportHistoryTTL, now: time.Now,
		entries: make(map[importHistoryCacheKey]importHistoryCacheEntry), inFlight: make(map[importHistoryCacheKey]*importHistoryInFlight),
	}
}
func (c *importHistoryCache) clockLocked() time.Time {
	if c.now != nil {
		return c.now()
	}
	return time.Now()
}
func (c *importHistoryCache) clock() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.clockLocked()
}
func (c *importHistoryCache) close() {
	if c != nil {
		c.mu.Lock()
		clear(c.entries)
		c.gen++
		c.mu.Unlock()
	}
}
func (c *importHistoryCache) invalidateRoute(baseURL, system string) {
	if c == nil {
		return
	}
	normBase, normSys := strings.TrimRight(strings.TrimSpace(baseURL), "/"), strings.ToLower(strings.TrimSpace(system))
	c.mu.Lock()
	defer c.mu.Unlock()
	c.gen++
	if normBase == "" && normSys == "" {
		clear(c.entries)
		return
	}
	for k := range c.entries {
		if (normBase == "" || k.baseURL == normBase) && (normSys == "" || strings.EqualFold(k.system, normSys)) {
			delete(c.entries, k)
		}
	}
}

func principalDigestForCache(user string) string {
	norm := strings.ToUpper(strings.TrimSpace(user))
	if norm == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(norm))
	return hex.EncodeToString(sum[:])
}

func cloneImportHistoryResult(in TransportImportHistoryResult) TransportImportHistoryResult {
	out := in
	out.Error, out.Systems = clonePtr(in.Error), make([]TransportImportHistorySystem, len(in.Systems))
	for i, sys := range in.Systems {
		sys.MaxRC = clonePtr(sys.MaxRC)
		steps := make([]TransportImportHistoryStep, len(sys.Steps))
		for j, st := range sys.Steps {
			st.RC = clonePtr(st.RC)
			steps[j] = st
		}
		sys.Steps = steps
		out.Systems[i] = sys
	}
	return out
}

func (c *importHistoryCache) getOrLoad(ctx context.Context, key importHistoryCacheKey, refresh bool, fetch func(context.Context) (TransportImportHistoryResult, error)) TransportImportHistoryResult {
	for {
		c.mu.Lock()
		now := c.clockLocked()
		if !refresh {
			if entry, ok := c.entries[key]; ok && now.Before(entry.expiresAt) {
				res := cloneImportHistoryResult(entry.result)
				c.mu.Unlock()
				return res
			}
			if f, ok := c.inFlight[key]; ok {
				c.mu.Unlock()
				select {
				case <-f.done:
					if f.err != nil && ctx.Err() == nil && errors.Is(f.err, context.Canceled) {
						continue
					}
					return cloneImportHistoryResult(f.result)
				case <-ctx.Done():
					return unavailableImportHistory(key.transport, now.UTC().Format(time.RFC3339), ctx.Err().Error())
				}
			}
		}
		f := &importHistoryInFlight{done: make(chan struct{})}
		if !refresh {
			c.inFlight[key] = f
		}
		startGen, ttl := c.gen, c.ttl
		if ttl <= 0 {
			ttl = defaultImportHistoryTTL
		}
		c.mu.Unlock()

		res, fetchErr := fetch(ctx)
		c.mu.Lock()
		f.result, f.err = res, fetchErr
		if !refresh && c.inFlight[key] == f {
			delete(c.inFlight, key)
		}
		if c.gen == startGen && ctx.Err() == nil && res.Available {
			c.entries[key] = importHistoryCacheEntry{result: cloneImportHistoryResult(res), expiresAt: c.clockLocked().Add(ttl)}
		}
		close(f.done)
		c.mu.Unlock()
		return cloneImportHistoryResult(res)
	}
}

func unavailableImportHistory(transport, ts, msg string) TransportImportHistoryResult {
	return TransportImportHistoryResult{Transport: transport, CachedAt: ts, Error: &msg, Systems: []TransportImportHistorySystem{}}
}

func (e *Engine) registerV010RPCs() {
	e.registerRPCMap(map[string]rpcHandler{
		"sap.transport.importHistory": e.rpcTransportImportHistory, "sap.dumps.list": e.rpcDumpsList, "sap.dumps.read": e.rpcDumpsRead,
		"sap.transports.trackerScopes": e.rpcTransportsTrackerScopes, "sap.transports.trackerList": e.rpcTransportsTrackerList,
		"sap.transports.trackerGet": e.rpcTransportsTrackerGet, "sap.transports.trackerCreate": e.rpcTransportsTrackerCreate,
		"sap.transports.search": e.rpcTransportsSearch, "sap.transports.inspect": e.rpcTransportsInspect,
	})
}

func (e *Engine) settingsTimeoutDuration(ctx context.Context) time.Duration {
	if e.settingsMgr != nil {
		if cfg, err := e.settingsMgr.Load(ctx); err == nil {
			if ms := e.settingsMgr.TimeoutMs(cfg); ms > 0 {
				return time.Duration(ms) * time.Millisecond
			}
		}
	}
	return 0
}

func (e *Engine) profileRecordToViewsProfile(ctx context.Context, rec ProfileRecord) views.Profile {
	vp := views.Profile{
		ID: rec.ID, Label: rec.Label, System: rec.System, Client: rec.Client,
		BaseURL: rec.BaseURL, Tier: rec.Tier, ReadOnly: rec.ReadOnly, AllowWrites: rec.AllowWrites,
		AllowedNamespaces: normalizeNamespaceSet(rec.AllowedNamespaces), Timeout: e.settingsTimeoutDuration(ctx),
	}
	if rec.Credentials != nil {
		vp.User, vp.Password = rec.Credentials.User, rec.Credentials.Password
	} else {
		if rec.UserFile != "" {
			vp.User, _ = readCredentialFile(rec.UserFile)
		}
		if rec.PasswordFile != "" {
			vp.Password, _ = readCredentialFile(rec.PasswordFile)
		}
	}
	return vp
}

func (e *Engine) resolveProfileForRPCWithEnv(ctx context.Context, workspaceID, profileID, system, targetEnv, toolOrRPC string) (views.Profile, *ProfileRecord, *ResolvedContext, *ResolvedLandscapeTarget, error) {
	wsID, profID, sys := strings.TrimSpace(workspaceID), strings.TrimSpace(profileID), strings.TrimSpace(system)
	var (
		baseProf *ProfileRecord
		rc       *ResolvedContext
	)
	switch {
	case wsID != "":
		threadID := ""
		if caller := callerFocusFromContext(ctx); caller != nil {
			threadID = strings.TrimSpace(caller.ThreadId)
		}
		resolvedRC, err := e.resolveThreadContextByID(ctx, wsID, threadID, true)
		if err != nil {
			return views.Profile{}, nil, nil, nil, err
		}
		rc, baseProf = resolvedRC, resolvedRC.Profile
	case profID != "" || sys != "":
		if e.settingsMgr == nil {
			return views.Profile{}, nil, nil, nil, errors.New("Настройки SAP не инициализированы.")
		}
		cfg, err := e.settingsMgr.Load(ctx)
		if err != nil {
			return views.Profile{}, nil, nil, nil, err
		}
		chosen, err := findProfileByIDOrSystem(cfg, profID, sys)
		if err != nil {
			return views.Profile{}, nil, nil, nil, err
		}
		resolved, err := e.settingsMgr.CredentialsFor(ctx, *chosen, false)
		if err != nil {
			return views.Profile{}, nil, nil, nil, err
		}
		baseProf = &resolved
	default:
		resolvedRC, err := e.activeContext(ctx, "", true)
		if err != nil {
			return views.Profile{}, nil, nil, nil, err
		}
		rc, baseProf = resolvedRC, resolvedRC.Profile
	}
	if strings.TrimSpace(targetEnv) != "" || strings.TrimSpace(toolOrRPC) != "" {
		target, err := e.resolveReadTarget(ctx, baseProf, targetEnv, toolOrRPC)
		if err != nil {
			return views.Profile{}, nil, nil, nil, err
		}
		return target.Profile, target.ProfileRec, rc, target, nil
	}
	if rc != nil {
		return rc.toViewsContext().Profile, rc.Profile, rc, nil, nil
	}
	return e.profileRecordToViewsProfile(ctx, *baseProf), baseProf, nil, nil, nil
}

func (e *Engine) rpcTransportImportHistory(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		WorkspaceID, ProfileID, System, TargetEnv, Transport string
		Refresh                                              bool
	}](raw)
	nowRFC, trimmed := e.importHistoryNow().UTC().Format(time.RFC3339), strings.TrimSpace(in.Transport)
	if trimmed == "" || strings.EqualFold(trimmed, "$TMP") {
		return TransportImportHistoryResult{Transport: trimmed, Local: true, CachedAt: nowRFC, Systems: []TransportImportHistorySystem{}}, nil
	}
	upperTransport := strings.ToUpper(trimmed)
	vp, _, _, _, err := e.resolveProfileForRPCWithEnv(ctx, in.WorkspaceID, in.ProfileID, in.System, in.TargetEnv, "sap.transport.importHistory")
	if err != nil {
		var pde *policy.PolicyDeniedError
		if errors.As(err, &pde) {
			return nil, err
		}
		return unavailableImportHistory(upperTransport, nowRFC, store.RedactAuditText(err.Error(), diagnostics.Credentials{}, nil)), nil
	}
	return e.fetchTransportImportHistory(ctx, vp, upperTransport, in.Refresh), nil
}

func (e *Engine) importHistoryNow() time.Time {
	if e != nil && e.sapBridge != nil && e.sapBridge.importHistory != nil {
		return e.sapBridge.importHistory.clock()
	}
	return time.Now()
}

func (e *Engine) fetchTransportImportHistory(ctx context.Context, vp views.Profile, upperTransport string, refresh bool) TransportImportHistoryResult {
	nowRFC := e.importHistoryNow().UTC().Format(time.RFC3339)
	if e == nil || e.sapBridge == nil {
		return unavailableImportHistory(upperTransport, nowRFC, "SAP MCP passthrough client is not configured.")
	}
	creds := diagnostics.Credentials{User: vp.User, Password: vp.Password}
	redactMsg := func(msg string) string {
		return store.RedactAuditText(diagnostics.CredentialRedactor(creds)(msg), creds, nil)
	}
	load := func(cctx context.Context) (TransportImportHistoryResult, error) {
		ts := e.importHistoryNow().UTC().Format(time.RFC3339)
		toolMeta := findPassthroughTool(e.sapBridge.ListPassthroughTools(cctx, vp), "transport_import_history")
		if toolMeta == nil {
			return unavailableImportHistory(upperTransport, ts, redactMsg(fmt.Sprintf("Tool sap_transport_import_history is not advertised by SAP MCP endpoint for system %s", strings.TrimSpace(vp.System)))), nil
		}
		argKey := resolveSingleRequiredArgKey(toolMeta.InputSchema, "transportNumber")
		rawRes, callErr := e.sapBridge.CallPassthroughTool(cctx, vp, "transport_import_history", map[string]any{argKey: upperTransport})
		if callErr != nil {
			return unavailableImportHistory(upperTransport, ts, redactMsg(callErr.Error())), callErr
		}
		return TransportImportHistoryResult{Transport: upperTransport, Available: true, CachedAt: ts, Systems: normalizeImportHistorySystems(rawRes)}, nil
	}
	if e.sapBridge.importHistory == nil {
		res, _ := load(ctx)
		return res
	}
	return e.sapBridge.importHistory.getOrLoad(ctx, importHistoryCacheKey{
		baseURL: strings.TrimRight(strings.TrimSpace(vp.BaseURL), "/"), system: strings.TrimSpace(vp.System),
		principalDigest: principalDigestForCache(vp.User), transport: upperTransport,
	}, refresh, load)
}

func resolveSingleRequiredArgKey(schema map[string]any, defaultKey string) string {
	props, _ := schema["properties"].(map[string]any)
	if req := stringSliceFromAny(schema["required"]); len(req) == 1 {
		if cand := strings.TrimSpace(req[0]); cand != "" && (len(props) == 0 || hasKey(props, cand)) {
			return cand
		}
	}
	if hasKey(props, defaultKey) {
		return defaultKey
	}
	if len(props) == 1 {
		for k := range props {
			if t := strings.TrimSpace(k); t != "" {
				return t
			}
		}
	}
	return defaultKey
}

func resolveSchemaParamKey(schema map[string]any, defaultKey string, candidates ...string) string {
	props, _ := schema["properties"].(map[string]any)
	for _, cand := range candidates {
		if hasKey(props, cand) {
			return cand
		}
	}
	return defaultKey
}

func normalizeImportHistorySystems(raw any) []TransportImportHistorySystem {
	systems := []TransportImportHistorySystem{}
	if raw == nil {
		return systems
	}
	rawMaps, found := extractMapRows(raw, "systems", "queue", "entries", "history", "imports", "targets", "items", "data")
	if !found {
		if m, ok := raw.(map[string]any); ok && m != nil && (hasKey(m, "steps") || hasKey(m, "system") || hasKey(m, "systemId")) {
			rawMaps = []map[string]any{m}
		}
	}
	for _, m := range rawMaps {
		sysID, role := mapUpper(m, "systemId", "system", "sysid", "targetSystem", "sid"), mapUpper(m, "role", "tier", "environment", "env")
		if normEnv, ok := policy.NormalizeEnvironment(role); ok {
			role = string(normEnv)
		} else if role == "" && sysID != "" {
			role = inferLandscapeRole(sysID)
		}
		steps := normalizeImportHistorySteps(m)
		maxRC := parseOptionalInt(m, "maxRc", "maxReturnCode", "rc", "returnCode", "retcode")
		if maxRC == nil {
			for _, st := range steps {
				if st.RC != nil && (maxRC == nil || *st.RC > *maxRC) {
					maxRC = clonePtr(st.RC)
				}
			}
		}
		lastImported := mapStr(m, "lastImportedAt", "importedAt", "timestamp", "lastTimestamp")
		if lastImported == "" {
			for _, st := range steps {
				if st.Timestamp > lastImported {
					lastImported = st.Timestamp
				}
			}
		}
		systems = append(systems, TransportImportHistorySystem{System: sysID, Role: role, Status: normalizeImportStatus(maxRC), MaxRC: maxRC, LastImportedAt: lastImported, Steps: steps})
	}
	return systems
}

func normalizeImportHistorySteps(m map[string]any) []TransportImportHistoryStep {
	rawSteps, _ := extractMapRows(m, "steps", "entries", "actions", "logs")
	steps := make([]TransportImportHistoryStep, 0, len(rawSteps))
	for _, sm := range rawSteps {
		ts := firstNonEmptyStr(mapStr(sm, "timestamp", "importedAt", "dateTime"), strings.TrimSpace(mapStr(sm, "date")+" "+mapStr(sm, "time")))
		steps = append(steps, TransportImportHistoryStep{
			Step: mapStr(sm, "step", "stepId", "action", "code"), Description: mapStr(sm, "description", "text", "stepText", "name"),
			RC: parseOptionalInt(sm, "rc", "returnCode", "retcode", "maxRc"), Timestamp: ts,
		})
	}
	return steps
}

func normalizeImportStatus(maxRC *int) string {
	switch {
	case maxRC == nil:
		return "pending"
	case *maxRC <= 0:
		return "ok"
	case *maxRC <= 4:
		return "warning"
	default:
		return "error"
	}
}

func inferLandscapeRole(sysID string) string {
	up := strings.ToUpper(strings.TrimSpace(sysID))
	if up == "" {
		return ""
	}
	if env := policy.ResolveSapEnvironment(&policy.ProfileInfo{System: up}); policy.IsValidEnvironment(string(env)) {
		return string(env)
	}
	if len(up) == 3 {
		if r := map[byte]string{'P': "PRD", 'Q': "TEST", 'T': "TEST", 'D': "DEV"}[up[2]]; r != "" {
			return r
		}
	}
	return string(policy.EnvUnknown)
}

func parseOptionalInt(m map[string]any, keys ...string) *int {
	for _, k := range keys {
		if raw := m[k]; raw != nil {
			if v, ok := anyToInt(raw); ok {
				return &v
			}
		}
	}
	return nil
}

func anyToInt(raw any) (int, bool) {
	switch x := raw.(type) {
	case int:
		return x, true
	case int64:
		return int(x), true
	case float64:
		return int(x), !math.IsNaN(x) && !math.IsInf(x, 0)
	case json.Number:
		if i, err := x.Int64(); err == nil {
			return int(i), true
		}
		if f, err := x.Float64(); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) {
			return int(f), true
		}
	case string:
		if i, err := strconv.Atoi(strings.TrimSpace(x)); err == nil {
			return i, true
		}
	}
	return 0, false
}

func firstNonEmptyStr(vals ...string) string {
	for _, v := range vals {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}
