package engine

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"sort"
	"strings"
	"time"

	"sap-ade-sidecar/internal/bugreport"
	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/protocol"
)

const (
	sapSyncSchemaVersion      = 1
	sapProjectSettingsKVKey   = "sap-project-settings"
	sapGlobalPoliciesKVKey    = "sap-sync-policies"
	sapProjectSettingsFile    = "project-settings.json"
	maxProjectSettingsFileLen = 512 * 1024
)

type SapSyncSecretRef struct {
	Mode  string `json:"mode"`
	RefID string `json:"refId,omitempty"`
}

type SapSyncLandscapeEnvironment struct {
	Env          string                  `json:"env"`
	System       string                  `json:"system"`
	Client       string                  `json:"client"`
	BaseURL      string                  `json:"baseUrl"`
	Enabled      bool                    `json:"enabled"`
	Capabilities *policy.EnvCapabilities `json:"capabilities,omitempty"`
	SecretRef    *SapSyncSecretRef       `json:"secretRef,omitempty"`
}

type SapSyncProfile struct {
	ID                  string                                 `json:"id"`
	Label               string                                 `json:"label"`
	System              string                                 `json:"system"`
	Client              string                                 `json:"client"`
	BaseURL             string                                 `json:"baseUrl"`
	DefaultEnv          string                                 `json:"defaultEnv"`
	AllowedNamespaces   []string                               `json:"allowedNamespaces,omitempty"`
	Git                 *GitChoice                             `json:"git"`
	ReadOnly            bool                                   `json:"readOnly,omitempty"`
	AllowWrites         *bool                                  `json:"allowWrites,omitempty"`
	ATCGateMode         string                                 `json:"atcGateMode,omitempty"`
	ATCGateThreshold    string                                 `json:"atcGateThreshold,omitempty"`
	ATCGateAction       string                                 `json:"atcGateAction,omitempty"`
	DefaultCheckVariant string                                 `json:"defaultCheckVariant,omitempty"`
	UpdatedAt           string                                 `json:"updatedAt,omitempty"`
	SecretRef           *SapSyncSecretRef                      `json:"secretRef,omitempty"`
	Environments        map[string]SapSyncLandscapeEnvironment `json:"environments"`
}

type SapSyncGlobalSettings struct {
	AgentMcp               bool                  `json:"agentMcp"`
	TimeoutSeconds         int                   `json:"timeoutSeconds"`
	McpRoleProfile         string                `json:"mcpRoleProfile"`
	McpSpillThresholdBytes *int                  `json:"mcpSpillThresholdBytes,omitempty"`
	DefaultGit             *GitChoice            `json:"defaultGit"`
	BugReporting           *bugreport.Config     `json:"bugReporting,omitempty"`
	PrWritingStyle         *PrWritingStyleConfig `json:"prWritingStyle,omitempty"`
}

type SapSyncProjectSetting struct {
	ProjectID           string                `json:"projectId"`
	ProfileID           string                `json:"profileId,omitempty"`
	DefaultEnv          string                `json:"defaultEnv,omitempty"`
	Transports          []string              `json:"transports,omitempty"`
	ATCGateMode         string                `json:"atcGateMode,omitempty"`
	ATCGateThreshold    string                `json:"atcGateThreshold,omitempty"`
	ATCGateAction       string                `json:"atcGateAction,omitempty"`
	DefaultCheckVariant string                `json:"defaultCheckVariant,omitempty"`
	AllowedNamespaces   []string              `json:"allowedNamespaces,omitempty"`
	Policy              *policy.Policy        `json:"policy,omitempty"`
	PrWritingStyle      *PrWritingStyleConfig `json:"prWritingStyle,omitempty"`
	UpdatedAt           string                `json:"updatedAt,omitempty"`
}

type SapSyncSnapshot struct {
	SchemaVersion   int                     `json:"schemaVersion"`
	Revision        int                     `json:"revision"`
	UpdatedAt       string                  `json:"updatedAt"`
	Digest          string                  `json:"digest"`
	Settings        SapSyncGlobalSettings   `json:"settings"`
	Profiles        []SapSyncProfile        `json:"profiles"`
	ProjectSettings []SapSyncProjectSetting `json:"projectSettings"`
	Policies        *policy.Policy          `json:"policies,omitempty"`
}

type SapSyncExportParams struct {
	IncludeProjectSettings *bool `json:"includeProjectSettings,omitempty"`
	IncludePolicies        *bool `json:"includePolicies,omitempty"`
}
type SapSyncExportResult struct {
	Snapshot SapSyncSnapshot `json:"snapshot"`
}
type SapSyncChangeItem struct {
	Scope  string `json:"scope"`
	ID     string `json:"id"`
	Action string `json:"action"`
	Detail string `json:"detail,omitempty"`
}
type SapSyncSkippedItem struct {
	Scope  string `json:"scope"`
	ID     string `json:"id"`
	Reason string `json:"reason"`
}
type SapSyncConflictItem struct {
	Scope      string `json:"scope"`
	ID         string `json:"id"`
	Field      string `json:"field,omitempty"`
	Resolution string `json:"resolution"`
	Reason     string `json:"reason,omitempty"`
}
type SapSyncImportSummary struct {
	AppliedCount  int `json:"appliedCount"`
	SkippedCount  int `json:"skippedCount"`
	ConflictCount int `json:"conflictCount"`
}
type SapSyncImportParams struct {
	Snapshot         *SapSyncSnapshot `json:"snapshot"`
	Strategy         string           `json:"strategy,omitempty"`
	DryRun           bool             `json:"dryRun,omitempty"`
	ExpectedRevision *int             `json:"expectedRevision,omitempty"`
}
type SapSyncImportResult struct {
	SchemaVersion  int                   `json:"schemaVersion"`
	DryRun         bool                  `json:"dryRun"`
	Strategy       string                `json:"strategy"`
	Changed        bool                  `json:"changed"`
	RevisionBefore int                   `json:"revisionBefore"`
	RevisionAfter  int                   `json:"revisionAfter"`
	DigestBefore   string                `json:"digestBefore"`
	DigestAfter    string                `json:"digestAfter"`
	Applied        []SapSyncChangeItem   `json:"applied"`
	Skipped        []SapSyncSkippedItem  `json:"skipped"`
	Conflicts      []SapSyncConflictItem `json:"conflicts"`
	Summary        SapSyncImportSummary  `json:"summary"`
	Snapshot       SapSyncSnapshot       `json:"snapshot"`
}

var (
	allowedSyncRoleProfiles    = map[string]bool{"full": true, "read-only": true, "abap-author": true, "cts-ops": true}
	forbiddenSecretKeyNorms    = map[string]bool{"password": true, "passwd": true, "pwd": true, "token": true, "accesstoken": true, "refreshtoken": true, "authtoken": true, "bearertoken": true, "idtoken": true, "apikey": true, "secret": true, "clientsecret": true, "sharedsecret": true, "authorization": true, "authheader": true, "cookie": true, "credentials": true, "credential": true, "credentialkey": true, "privatekey": true, "userfile": true, "passwordfile": true}
	forbiddenLocalPathKeyNorms = map[string]bool{"executable": true, "allowunprotectedfilesecrets": true, "worktreepath": true, "localpath": true, "filepath": true, "path": true}
	syncGlobalSettingPatches   = []struct {
		key   string
		apply func(*SapSyncGlobalSettings, SapSyncGlobalSettings)
	}{
		{"agentMcp", func(d *SapSyncGlobalSettings, s SapSyncGlobalSettings) { d.AgentMcp = s.AgentMcp }},
		{"timeoutSeconds", func(d *SapSyncGlobalSettings, s SapSyncGlobalSettings) { d.TimeoutSeconds = s.TimeoutSeconds }},
		{"mcpRoleProfile", func(d *SapSyncGlobalSettings, s SapSyncGlobalSettings) {
			if s.McpRoleProfile != "" {
				d.McpRoleProfile = s.McpRoleProfile
			}
		}},
		{"mcpSpillThresholdBytes", func(d *SapSyncGlobalSettings, s SapSyncGlobalSettings) {
			d.McpSpillThresholdBytes = clonePtr(s.McpSpillThresholdBytes)
		}},
		{"defaultGit", func(d *SapSyncGlobalSettings, s SapSyncGlobalSettings) { d.DefaultGit = cloneGitChoice(s.DefaultGit) }},
		{"bugReporting", func(d *SapSyncGlobalSettings, s SapSyncGlobalSettings) {
			d.BugReporting = cloneBugReportingConfig(s.BugReporting)
		}},
		{"prWritingStyle", func(d *SapSyncGlobalSettings, s SapSyncGlobalSettings) {
			d.PrWritingStyle = clonePrWritingStyleConfig(s.PrWritingStyle)
		}},
	}
)

func (e *Engine) registerSyncRPCs() {
	e.registerRPCMap(map[string]rpcHandler{"sap.sync.exportSnapshot": e.rpcSyncExportSnapshot, "sap.sync.importSnapshot": e.rpcSyncImportSnapshot})
}
func normalizeKeyToken(k string) string {
	return strings.NewReplacer("_", "", "-", "", " ", "").Replace(strings.ToLower(strings.TrimSpace(k)))
}
func isForbiddenSecretKey(k string) bool {
	norm := normalizeKeyToken(k)
	return norm != "secretref" && forbiddenSecretKeyNorms[norm]
}

func detectForbiddenSecretFields(v any, path string) error {
	switch cur := v.(type) {
	case map[string]any:
		for _, k := range slices.Sorted(maps.Keys(cur)) {
			cp := path + "." + k
			if isForbiddenSecretKey(k) {
				return fmt.Errorf("validation error: forbidden secret field %q at %s", k, cp)
			}
			if normalizeKeyToken(k) == "secretref" {
				if refObj, ok := cur[k].(map[string]any); ok {
					for rk := range refObj {
						if rk != "mode" && rk != "refId" {
							return fmt.Errorf("validation error: forbidden field %q inside secretRef at %s", rk, cp)
						}
					}
				}
			}
			if err := detectForbiddenSecretFields(cur[k], cp); err != nil {
				return err
			}
		}
	case []any:
		for i, item := range cur {
			if err := detectForbiddenSecretFields(item, fmt.Sprintf("%s[%d]", path, i)); err != nil {
				return err
			}
		}
	}
	return nil
}

func sanitizeArbitraryJSON(v any) any {
	switch cur := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(cur))
		for k, val := range cur {
			if !isForbiddenSecretKey(k) && !forbiddenLocalPathKeyNorms[normalizeKeyToken(k)] {
				out[k] = sanitizeArbitraryJSON(val)
			}
		}
		return out
	case []any:
		out := make([]any, len(cur))
		for i, item := range cur {
			out[i] = sanitizeArbitraryJSON(item)
		}
		return out
	default:
		return cur
	}
}

func cloneGitChoice(g *GitChoice) *GitChoice {
	if g == nil {
		return nil
	}
	return &GitChoice{ProjectID: strings.TrimSpace(g.ProjectID), BaseBranch: strings.TrimSpace(g.BaseBranch)}
}
func cloneBugReportingConfig(in *bugreport.Config) *bugreport.Config {
	if in == nil {
		return nil
	}
	norm := bugreport.NormalizeConfig(*in)
	return &norm
}
func cloneGlobalSettings(in SapSyncGlobalSettings) SapSyncGlobalSettings {
	in.DefaultGit, in.McpSpillThresholdBytes = cloneGitChoice(in.DefaultGit), clonePtr(in.McpSpillThresholdBytes)
	in.BugReporting, in.PrWritingStyle = cloneBugReportingConfig(in.BugReporting), clonePrWritingStyleConfig(in.PrWritingStyle)
	return in
}
func clonePolicy(p *policy.Policy) *policy.Policy {
	if p == nil {
		return nil
	}
	envs := make(map[policy.Environment]policy.EnvRules, len(p.Environments))
	for env, rules := range p.Environments {
		rules.Operations = maps.Clone(rules.Operations)
		if rules.Operations == nil {
			rules.Operations = map[string]policy.Decision{}
		}
		envs[env] = rules
	}
	return &policy.Policy{SchemaVersion: p.SchemaVersion, Environments: envs}
}

func sortUniqueStrings(in []string, upper bool) []string {
	out := uniqueStrings(in, true, upper)
	if len(out) == 0 {
		return nil
	}
	sort.Strings(out)
	return out
}

func buildSecretRef(profileID, env, credKey, userFile, passFile string) *SapSyncSecretRef {
	if strings.TrimSpace(credKey) != "" {
		return &SapSyncSecretRef{Mode: "stored", RefID: fmt.Sprintf("sap-profile:%s:%s", profileID, env)}
	}
	if strings.TrimSpace(userFile) != "" || strings.TrimSpace(passFile) != "" {
		return &SapSyncSecretRef{Mode: "files", RefID: fmt.Sprintf("sap-profile:%s:%s", profileID, env)}
	}
	return &SapSyncSecretRef{Mode: "none"}
}

func normalizeSyncATCPolicy(rawMode, rawThreshold, rawAction string) (string, string, string, error) {
	for _, c := range []struct {
		raw string
		fn  func(string) (string, error)
	}{{rawMode, normalizeATCGateMode}, {rawThreshold, normalizeATCGateThreshold}, {rawAction, normalizeATCGateAction}} {
		if strings.TrimSpace(c.raw) != "" {
			if _, err := c.fn(c.raw); err != nil {
				return "", "", "", err
			}
		}
	}
	effTh, effAct := resolveProfileATCPolicy(rawMode, rawThreshold, rawAction)
	m, th, act := encodeATCPolicyFields(effTh, effAct, strings.TrimSpace(rawAction) != "")
	return m, th, act, nil
}

type orderedEnvEntry[T any] struct {
	rawKey    string
	canonical policy.Environment
	isExact   bool
	val       T
}

func orderedEnvEntries[K ~string, T any](raw map[K]T, errFmt string) ([]orderedEnvEntry[T], error) {
	entries := make([]orderedEnvEntry[T], 0, len(raw))
	for rk, val := range raw {
		ce, ok := policy.NormalizeEnvironment(string(rk))
		if !ok {
			return nil, fmt.Errorf(errFmt, string(rk))
		}
		entries = append(entries, orderedEnvEntry[T]{string(rk), ce, strings.EqualFold(strings.TrimSpace(string(rk)), string(ce)), val})
	}
	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].isExact != entries[j].isExact {
			return !entries[i].isExact
		}
		return entries[i].rawKey < entries[j].rawKey
	})
	return entries, nil
}

func prdCapabilitiesOrDefault(env policy.Environment, in *policy.EnvCapabilities) *policy.EnvCapabilities {
	if env != policy.EnvPRD {
		return nil
	}
	if in != nil {
		return clonePtr(in)
	}
	def := policy.DefaultPRDCapabilities()
	return &def
}

func profileRecordToSync(p ProfileRecord) SapSyncProfile {
	norm := normalizeLandscapeProfile(p)
	primaryEnv, envs := string(norm.PrimaryEnv()), make(map[string]SapSyncLandscapeEnvironment, len(norm.Environments))
	for _, env := range policy.AllEnvironments {
		if rec, ok := norm.Environments[string(env)]; ok {
			envs[string(env)] = SapSyncLandscapeEnvironment{
				Env: string(env), System: strings.TrimSpace(rec.System), Client: strings.TrimSpace(rec.Client),
				BaseURL: strings.TrimSpace(rec.BaseURL), Enabled: rec.Enabled,
				Capabilities: prdCapabilitiesOrDefault(env, rec.Capabilities),
				SecretRef:    buildSecretRef(norm.ID, string(env), rec.CredentialKey, rec.UserFile, rec.PasswordFile),
			}
		}
	}
	topRef := buildSecretRef(norm.ID, primaryEnv, norm.CredentialKey, norm.UserFile, norm.PasswordFile)
	if pr, ok := norm.Environments[primaryEnv]; ok {
		topRef = buildSecretRef(norm.ID, primaryEnv, pr.CredentialKey, pr.UserFile, pr.PasswordFile)
	}
	atcM, atcT, atcA, _ := normalizeSyncATCPolicy(norm.ATCGateMode, norm.ATCGateThreshold, norm.ATCGateAction)
	return SapSyncProfile{
		ID: strings.TrimSpace(norm.ID), Label: strings.TrimSpace(norm.Label), System: strings.TrimSpace(norm.System),
		Client: strings.TrimSpace(norm.Client), BaseURL: strings.TrimSpace(norm.BaseURL), DefaultEnv: primaryEnv,
		AllowedNamespaces: sortUniqueStrings(norm.AllowedNamespaces, true), Git: cloneGitChoice(norm.Git),
		ReadOnly: norm.ReadOnly, AllowWrites: clonePtr(norm.AllowWrites),
		ATCGateMode: atcM, ATCGateThreshold: atcT, ATCGateAction: atcA, DefaultCheckVariant: strings.TrimSpace(norm.DefaultCheckVariant),
		UpdatedAt: strings.TrimSpace(norm.UpdatedAt.String()), SecretRef: topRef, Environments: envs,
	}
}

func (e *Engine) loadSafeGlobalSettings(ctx context.Context, cfg *LoadedSettings) SapSyncGlobalSettings {
	out := SapSyncGlobalSettings{TimeoutSeconds: defaultTimeoutSeconds, McpRoleProfile: "full"}
	if cfg != nil {
		out.AgentMcp = cfg.AgentMcp
		if cfg.Registry.TimeoutSeconds != nil && *cfg.Registry.TimeoutSeconds > 0 {
			out.TimeoutSeconds = *cfg.Registry.TimeoutSeconds
		}
		if rp := strings.TrimSpace(cfg.RoleProfile); allowedSyncRoleProfiles[rp] {
			out.McpRoleProfile = rp
		}
		out.DefaultGit, out.BugReporting, out.PrWritingStyle = cloneGitChoice(cfg.Registry.DefaultGit), cloneBugReportingConfig(cfg.Registry.BugReporting), sanitizePrWritingStyleForSync(cfg.Registry.PrWritingStyle)
	}
	if e.settingsStore != nil {
		var v int
		if raw, found, err := e.settingsStore.Get(ctx, "mcpSpillThresholdBytes"); err == nil && found && json.Unmarshal(raw, &v) == nil && v > 0 {
			out.McpSpillThresholdBytes = &v
		}
	}
	return out
}

func normalizePolicyForSync(raw *policy.Policy) (*policy.Policy, error) {
	if raw == nil {
		return nil, nil
	}
	if raw.SchemaVersion != 0 && raw.SchemaVersion != policy.SchemaVersion {
		return nil, fmt.Errorf("validation error: unsupported policy schemaVersion %d", raw.SchemaVersion)
	}
	if len(raw.Environments) == 0 {
		return nil, errors.New("validation error: policy environments must not be empty")
	}
	entries, err := orderedEnvEntries(raw.Environments, "validation error: unknown policy environment %q")
	if err != nil {
		return nil, err
	}
	validDec := func(d policy.Decision) bool {
		return d == policy.DecisionAllow || d == policy.DecisionConfirm || d == policy.DecisionDeny
	}
	normEnvs := make(map[policy.Environment]policy.EnvRules, len(entries))
	for _, item := range entries {
		rules := item.val
		for _, cat := range policy.AllCategories {
			if dec := rules.CategoryDecision(cat); dec != "" && !validDec(dec) {
				return nil, fmt.Errorf("validation error: invalid policy decision %q for %s.%s", dec, item.canonical, cat)
			}
		}
		ops := make(map[string]policy.Decision, len(rules.Operations))
		for op, dec := range rules.Operations {
			if !validDec(dec) {
				return nil, fmt.Errorf("validation error: invalid policy decision %q for %s.operations.%s", dec, item.canonical, op)
			}
			ops[op] = dec
		}
		rules.Operations = ops
		normEnvs[item.canonical] = rules
	}
	return &policy.Policy{SchemaVersion: policy.SchemaVersion, Environments: normEnvs}, nil
}

func normalizeProjectSettingFromMap(raw map[string]any, fallbackID string) (SapSyncProjectSetting, bool) {
	sanitized, _ := sanitizeArbitraryJSON(raw).(map[string]any)
	projectID := firstNonEmptyStr(mapStr(sanitized, "projectId", "workspaceId"), fallbackID)
	if sanitized == nil || projectID == "" {
		return SapSyncProjectSetting{}, false
	}
	ps := SapSyncProjectSetting{
		ProjectID: projectID, ProfileID: mapStr(sanitized, "profileId"),
		DefaultCheckVariant: mapStr(sanitized, "defaultCheckVariant"), UpdatedAt: mapStr(sanitized, "updatedAt"),
		Transports: sortUniqueStrings(stringSliceFromAny(sanitized["transports"]), true),
	}
	if ne, ok := policy.NormalizeEnvironment(mapStr(sanitized, "defaultEnv")); ok {
		ps.DefaultEnv = string(ne)
	}
	if g, t, a := mapStr(sanitized, "atcGateMode"), mapStr(sanitized, "atcGateThreshold"), mapStr(sanitized, "atcGateAction"); g != "" || t != "" || a != "" {
		if m, th, act, err := normalizeSyncATCPolicy(g, t, a); err == nil {
			ps.ATCGateMode, ps.ATCGateThreshold, ps.ATCGateAction = m, th, act
		}
	}
	if rawNS := stringSliceFromAny(sanitized["allowedNamespaces"]); len(rawNS) > 0 {
		if ns, err := abap.NormalizeCustomerNamespaces(rawNS); err == nil {
			ps.AllowedNamespaces = sortUniqueStrings(ns, true)
		}
	}
	if b, err := json.Marshal(sanitized["policy"]); sanitized["policy"] != nil && err == nil {
		var p policy.Policy
		if json.Unmarshal(b, &p) == nil {
			ps.Policy, _ = normalizePolicyForSync(&p)
		}
	}
	if b, err := json.Marshal(sanitized["prWritingStyle"]); sanitized["prWritingStyle"] != nil && err == nil {
		var style PrWritingStyleConfig
		if json.Unmarshal(b, &style) == nil {
			ps.PrWritingStyle = sanitizePrWritingStyleForSync(&style)
		}
	}
	return ps, true
}

func decodeProjectSettingsAny(decoded any, dst map[string]SapSyncProjectSetting, allowWrapper bool) {
	ingest := func(arr []any) {
		for _, item := range arr {
			if m, ok := item.(map[string]any); ok {
				if ps, ok := normalizeProjectSettingFromMap(m, ""); ok {
					dst[ps.ProjectID] = ps
				}
			}
		}
	}
	switch cur := decoded.(type) {
	case []any:
		ingest(cur)
	case map[string]any:
		if arr, ok := cur["projects"].([]any); allowWrapper && ok {
			ingest(arr)
			return
		}
		for _, k := range slices.Sorted(maps.Keys(cur)) {
			if m, ok := cur[k].(map[string]any); ok {
				if ps, ok := normalizeProjectSettingFromMap(m, k); ok {
					dst[ps.ProjectID] = ps
				}
			}
		}
	}
}

func (e *Engine) saveSyncKVJSON(ctx context.Context, key string, val any) error {
	if e.kv == nil {
		return errors.New("storage is not configured")
	}
	b, err := json.Marshal(val)
	if err != nil {
		return err
	}
	return e.kv.Set(ctx, key, b)
}

func (e *Engine) loadProjectSettings(ctx context.Context) ([]SapSyncProjectSetting, error) {
	byID := make(map[string]SapSyncProjectSetting)
	if strings.TrimSpace(e.stateDir) != "" {
		path := filepath.Join(e.stateDir, sapProjectSettingsFile)
		if info, err := os.Stat(path); err == nil && !info.IsDir() && info.Size() > 0 && info.Size() <= maxProjectSettingsFileLen {
			var decoded any
			if data, err := os.ReadFile(path); err == nil && json.Unmarshal(data, &decoded) == nil {
				decodeProjectSettingsAny(decoded, byID, true)
			}
		}
	}
	if e.kv != nil {
		raw, found, err := e.kv.Get(ctx, sapProjectSettingsKVKey)
		if err != nil {
			return nil, err
		}
		var decoded any
		if found && len(raw) > 0 && json.Unmarshal(raw, &decoded) == nil {
			decodeProjectSettingsAny(decoded, byID, false)
		}
	}
	return sortedMapValues(byID, func(a, b SapSyncProjectSetting) bool { return a.ProjectID < b.ProjectID }), nil
}

func (e *Engine) saveProjectSettings(ctx context.Context, list []SapSyncProjectSetting) error {
	cp := append([]SapSyncProjectSetting(nil), list...)
	sort.Slice(cp, func(i, j int) bool { return cp[i].ProjectID < cp[j].ProjectID })
	return e.saveSyncKVJSON(ctx, sapProjectSettingsKVKey, cp)
}

func (e *Engine) loadGlobalPolicies(ctx context.Context) (*policy.Policy, error) {
	if e.kv == nil {
		return nil, nil
	}
	raw, found, err := e.kv.Get(ctx, sapGlobalPoliciesKVKey)
	if err != nil || !found || len(raw) == 0 {
		return nil, err
	}
	var p policy.Policy
	if json.Unmarshal(raw, &p) != nil {
		return nil, nil
	}
	norm, _ := normalizePolicyForSync(&p)
	return norm, nil
}

func (e *Engine) saveGlobalPolicies(ctx context.Context, p *policy.Policy) error {
	if p == nil {
		if e.kv == nil {
			return errors.New("storage is not configured")
		}
		return nil
	}
	return e.saveSyncKVJSON(ctx, sapGlobalPoliciesKVKey, p)
}

func sortedMapValues[K comparable, V any](m map[K]V, less func(a, b V) bool) []V {
	out := make([]V, 0, len(m))
	for _, v := range m {
		out = append(out, v)
	}
	sort.Slice(out, func(i, j int) bool { return less(out[i], out[j]) })
	return out
}

func computeSyncSnapshotDigest(snap SapSyncSnapshot) string {
	profiles, projects := make([]SapSyncProfile, len(snap.Profiles)), make([]SapSyncProjectSetting, len(snap.ProjectSettings))
	for i, p := range snap.Profiles {
		p.UpdatedAt = ""
		profiles[i] = p
	}
	for i, ps := range snap.ProjectSettings {
		ps.UpdatedAt = ""
		projects[i] = ps
	}
	b, _ := json.Marshal(struct {
		SchemaVersion   int                     `json:"schemaVersion"`
		Settings        SapSyncGlobalSettings   `json:"settings"`
		Profiles        []SapSyncProfile        `json:"profiles"`
		ProjectSettings []SapSyncProjectSetting `json:"projectSettings"`
		Policies        *policy.Policy          `json:"policies,omitempty"`
	}{snap.SchemaVersion, snap.Settings, profiles, projects, snap.Policies})
	sum := sha256.Sum256(b)
	return "sha256:" + hex.EncodeToString(sum[:])
}

func buildSyncSnapshot(revision int, updatedAt string, settings SapSyncGlobalSettings, profileRecords []ProfileRecord, projectSettings []SapSyncProjectSetting, policies *policy.Policy) SapSyncSnapshot {
	syncProfiles := make([]SapSyncProfile, len(profileRecords))
	for i, p := range profileRecords {
		syncProfiles[i] = profileRecordToSync(p)
	}
	sort.Slice(syncProfiles, func(i, j int) bool { return syncProfiles[i].ID < syncProfiles[j].ID })
	syncProjects := make([]SapSyncProjectSetting, len(projectSettings))
	for i, ps := range projectSettings {
		ps.Transports, ps.AllowedNamespaces = sortUniqueStrings(ps.Transports, true), sortUniqueStrings(ps.AllowedNamespaces, true)
		ps.Policy, ps.PrWritingStyle = clonePolicy(ps.Policy), sanitizePrWritingStyleForSync(ps.PrWritingStyle)
		syncProjects[i] = ps
	}
	sort.Slice(syncProjects, func(i, j int) bool { return syncProjects[i].ProjectID < syncProjects[j].ProjectID })
	settings.PrWritingStyle = sanitizePrWritingStyleForSync(settings.PrWritingStyle)
	snap := SapSyncSnapshot{
		SchemaVersion: sapSyncSchemaVersion, Revision: revision, UpdatedAt: strings.TrimSpace(updatedAt),
		Settings: settings, Profiles: syncProfiles, ProjectSettings: syncProjects, Policies: clonePolicy(policies),
	}
	snap.Digest = computeSyncSnapshotDigest(snap)
	return snap
}

func (e *Engine) rpcSyncExportSnapshot(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	e.settingsMgr.mu.Lock()
	defer e.settingsMgr.mu.Unlock()
	var in SapSyncExportParams
	if trimmed := strings.TrimSpace(string(raw)); trimmed != "" && trimmed != "null" && json.Unmarshal(raw, &in) != nil {
		return nil, errors.New("validation error: invalid exportSnapshot parameters")
	}
	cfg, err := e.settingsMgr.Load(ctx)
	if err != nil {
		return nil, err
	}
	projectSettings := []SapSyncProjectSetting{}
	if in.IncludeProjectSettings == nil || *in.IncludeProjectSettings {
		if projectSettings, err = e.loadProjectSettings(ctx); err != nil {
			return nil, err
		}
	}
	var globalPolicies *policy.Policy
	if in.IncludePolicies == nil || *in.IncludePolicies {
		if globalPolicies, err = e.loadGlobalPolicies(ctx); err != nil {
			return nil, err
		}
	}
	return SapSyncExportResult{Snapshot: buildSyncSnapshot(cfg.Registry.Revision, cfg.Registry.UpdatedAt.String(), e.loadSafeGlobalSettings(ctx, cfg), cfg.ProfileList, projectSettings, globalPolicies)}, nil
}

type validatedIncomingSnapshot struct {
	Snapshot      SapSyncSnapshot
	HasSettings   bool
	SettingFields map[string]bool
	HasPolicies   bool
}

func validateBaseURLNoSecret(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", errors.New("validation error: baseUrl is required")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("validation error: invalid baseUrl %q", trimmed)
	}
	if parsed.User != nil {
		return "", errors.New("validation error: baseUrl must not contain embedded credentials")
	}
	norm, err := canonical.GatewayURL(trimmed, false)
	if err != nil {
		return "", fmt.Errorf("validation error: invalid baseUrl: %w", err)
	}
	return norm, nil
}

func validateSecretRef(ref *SapSyncSecretRef, loc string) (*SapSyncSecretRef, error) {
	if ref == nil {
		return nil, nil
	}
	mode, refID := strings.TrimSpace(ref.Mode), strings.TrimSpace(ref.RefID)
	if mode != "stored" && mode != "files" && mode != "none" {
		return nil, fmt.Errorf("validation error: invalid secretRef.mode %q at %s", ref.Mode, loc)
	}
	if len(refID) > 128 || strings.ContainsAny(refID, "\r\n\t\x00 ") {
		return nil, fmt.Errorf("validation error: invalid secretRef.refId at %s", loc)
	}
	return &SapSyncSecretRef{Mode: mode, RefID: refID}, nil
}

func validateRFC3339Optional(ts, loc string) (string, error) {
	if ts = strings.TrimSpace(ts); ts == "" {
		return "", nil
	}
	parsed, err := time.Parse(time.RFC3339, ts)
	if err != nil {
		return "", fmt.Errorf("validation error: invalid RFC3339 timestamp at %s", loc)
	}
	return parsed.UTC().Format(time.RFC3339), nil
}

type commonSyncFields struct {
	defaultEnv                                                policy.Environment
	atcMode, atcThreshold, atcAction, checkVariant, updatedAt string
	namespaces                                                []string
}

func validateCommonSyncFields(rawEnv, rawMode, rawTh, rawAct, rawCV string, rawNS []string, rawTS, kind, id, loc string) (commonSyncFields, error) {
	var out commonSyncFields
	if strings.TrimSpace(rawEnv) != "" {
		env, ok := policy.NormalizeEnvironment(rawEnv)
		if !ok {
			return out, fmt.Errorf("validation error: unknown defaultEnv %q for %s %q", rawEnv, kind, id)
		}
		out.defaultEnv = env
	}
	var err error
	if out.atcMode, out.atcThreshold, out.atcAction, err = normalizeSyncATCPolicy(rawMode, rawTh, rawAct); err != nil {
		return out, fmt.Errorf("validation error: %v for %s %q", err, kind, id)
	}
	if out.checkVariant = strings.TrimSpace(rawCV); len(out.checkVariant) > 60 || strings.ContainsAny(out.checkVariant, "\r\n\t\x00") {
		return out, fmt.Errorf("validation error: invalid defaultCheckVariant for %s %q", kind, id)
	}
	if len(rawNS) > 0 {
		ns, err := abap.NormalizeCustomerNamespaces(rawNS)
		if err != nil {
			return out, fmt.Errorf("validation error: invalid allowedNamespaces for %s %q: %w", kind, id, err)
		}
		out.namespaces = sortUniqueStrings(ns, true)
	}
	out.updatedAt, err = validateRFC3339Optional(rawTS, loc+".updatedAt")
	return out, err
}

func validateSyncProfile(p SapSyncProfile, idx int) (SapSyncProfile, error) {
	loc, id, label, system, client := fmt.Sprintf("snapshot.profiles[%d]", idx), strings.TrimSpace(p.ID), strings.TrimSpace(p.Label), strings.TrimSpace(p.System), strings.TrimSpace(p.Client)
	switch {
	case !profileIDRe.MatchString(id):
		return SapSyncProfile{}, fmt.Errorf("validation error: invalid profile id %q at %s", p.ID, loc)
	case label == "":
		return SapSyncProfile{}, fmt.Errorf("validation error: empty profile label for %q", id)
	case !profileSystemRe.MatchString(system):
		return SapSyncProfile{}, fmt.Errorf("validation error: invalid system %q for profile %q", p.System, id)
	case !profileClientRe.MatchString(client):
		return SapSyncProfile{}, fmt.Errorf("validation error: invalid 3-digit client %q for profile %q", p.Client, id)
	}
	normURL, err := validateBaseURLNoSecret(p.BaseURL)
	if err != nil {
		return SapSyncProfile{}, fmt.Errorf("profile %q: %w", id, err)
	}
	cf, err := validateCommonSyncFields(p.DefaultEnv, p.ATCGateMode, p.ATCGateThreshold, p.ATCGateAction, p.DefaultCheckVariant, p.AllowedNamespaces, p.UpdatedAt, "profile", id, loc)
	if err != nil {
		return SapSyncProfile{}, err
	}
	topRef, err := validateSecretRef(p.SecretRef, loc+".secretRef")
	if err != nil {
		return SapSyncProfile{}, err
	}
	if p.Git != nil {
		if p.Git = cloneGitChoice(p.Git); p.Git.ProjectID == "" {
			return SapSyncProfile{}, fmt.Errorf("validation error: profile %q git.projectId must not be empty", id)
		}
	}
	normEnvs := make(map[string]SapSyncLandscapeEnvironment, len(p.Environments))
	if len(p.Environments) > 0 {
		pairs, err := orderedEnvEntries(p.Environments, fmt.Sprintf("validation error: unknown environment %%q in profile %q", id))
		if err != nil {
			return SapSyncProfile{}, err
		}
		for _, pair := range pairs {
			ev := pair.val
			if strings.TrimSpace(ev.Env) != "" {
				ve, ok := policy.NormalizeEnvironment(ev.Env)
				if !ok {
					return SapSyncProfile{}, fmt.Errorf("validation error: unknown environment field %q in profile %q", ev.Env, id)
				}
				if ve != pair.canonical {
					return SapSyncProfile{}, fmt.Errorf("validation error: environment key %q mismatches env field %q in profile %q", pair.rawKey, ev.Env, id)
				}
			}
			envSys, envCli, envURL := firstNonEmptyStr(ev.System, system), firstNonEmptyStr(ev.Client, client), normURL
			if !profileSystemRe.MatchString(envSys) {
				return SapSyncProfile{}, fmt.Errorf("validation error: invalid system %q for profile %q env %s", envSys, id, pair.canonical)
			}
			if !profileClientRe.MatchString(envCli) {
				return SapSyncProfile{}, fmt.Errorf("validation error: invalid client %q for profile %q env %s", envCli, id, pair.canonical)
			}
			if strings.TrimSpace(ev.BaseURL) != "" {
				if envURL, err = validateBaseURLNoSecret(ev.BaseURL); err != nil {
					return SapSyncProfile{}, fmt.Errorf("profile %q env %s: %w", id, pair.canonical, err)
				}
			}
			envRef, err := validateSecretRef(ev.SecretRef, fmt.Sprintf("%s.environments.%s.secretRef", loc, pair.canonical))
			if err != nil {
				return SapSyncProfile{}, err
			}
			normEnvs[string(pair.canonical)] = SapSyncLandscapeEnvironment{
				Env: string(pair.canonical), System: envSys, Client: envCli, BaseURL: envURL, Enabled: ev.Enabled,
				Capabilities: prdCapabilitiesOrDefault(pair.canonical, ev.Capabilities), SecretRef: envRef,
			}
		}
	} else {
		if cf.defaultEnv == "" {
			cf.defaultEnv = inferSingleProfileEnv(ProfileRecord{ID: id, Label: label, System: system, Client: client})
		}
		if !policy.IsValidEnvironment(string(cf.defaultEnv)) {
			return SapSyncProfile{}, fmt.Errorf("validation error: unable to determine environment (DEV/TEST/PRD) for profile %q", id)
		}
		normEnvs[string(cf.defaultEnv)] = SapSyncLandscapeEnvironment{
			Env: string(cf.defaultEnv), System: system, Client: client, BaseURL: normURL, Enabled: true,
			Capabilities: prdCapabilitiesOrDefault(cf.defaultEnv, nil), SecretRef: topRef,
		}
	}
	if cf.defaultEnv == "" {
		for _, wantEnabled := range []bool{true, false} {
			for _, cand := range policy.AllEnvironments {
				if entry, ok := normEnvs[string(cand)]; ok && (!wantEnabled || entry.Enabled) && cf.defaultEnv == "" {
					cf.defaultEnv = cand
				}
			}
		}
	} else if _, ok := normEnvs[string(cf.defaultEnv)]; !ok {
		return SapSyncProfile{}, fmt.Errorf("validation error: defaultEnv %s is not configured in profile %q environments", cf.defaultEnv, id)
	}
	if primary, ok := normEnvs[string(cf.defaultEnv)]; ok {
		system, client, normURL = primary.System, primary.Client, primary.BaseURL
	}
	return SapSyncProfile{
		ID: id, Label: label, System: system, Client: client, BaseURL: normURL, DefaultEnv: string(cf.defaultEnv),
		AllowedNamespaces: cf.namespaces, Git: p.Git, ReadOnly: p.ReadOnly, AllowWrites: clonePtr(p.AllowWrites),
		ATCGateMode: cf.atcMode, ATCGateThreshold: cf.atcThreshold,
		ATCGateAction: cf.atcAction, DefaultCheckVariant: cf.checkVariant, UpdatedAt: cf.updatedAt, SecretRef: topRef, Environments: normEnvs,
	}, nil
}

func validateSyncProjectSetting(ps SapSyncProjectSetting, idx int) (SapSyncProjectSetting, error) {
	loc, pid := fmt.Sprintf("snapshot.projectSettings[%d]", idx), strings.TrimSpace(ps.ProjectID)
	if pid == "" {
		return SapSyncProjectSetting{}, fmt.Errorf("validation error: empty projectId at %s", loc)
	}
	cf, err := validateCommonSyncFields(ps.DefaultEnv, ps.ATCGateMode, ps.ATCGateThreshold, ps.ATCGateAction, ps.DefaultCheckVariant, ps.AllowedNamespaces, ps.UpdatedAt, "projectSetting", pid, loc)
	if err != nil {
		return SapSyncProjectSetting{}, err
	}
	var normPol *policy.Policy
	if ps.Policy != nil {
		if normPol, err = normalizePolicyForSync(ps.Policy); err != nil {
			return SapSyncProjectSetting{}, fmt.Errorf("projectSetting %q: %w", pid, err)
		}
	}
	var normPrStyle *PrWritingStyleConfig
	if ps.PrWritingStyle != nil {
		norm, err := NormalizePrWritingStyle(*ps.PrWritingStyle)
		if err != nil {
			return SapSyncProjectSetting{}, fmt.Errorf("validation error: projectSetting %q %s", pid, strings.TrimPrefix(err.Error(), "validation error: "))
		}
		normPrStyle = &norm
	}
	return SapSyncProjectSetting{
		ProjectID: pid, ProfileID: strings.TrimSpace(ps.ProfileID), DefaultEnv: string(cf.defaultEnv),
		Transports: sortUniqueStrings(ps.Transports, true), ATCGateMode: cf.atcMode, ATCGateThreshold: cf.atcThreshold,
		ATCGateAction: cf.atcAction, DefaultCheckVariant: cf.checkVariant,
		AllowedNamespaces: cf.namespaces, Policy: normPol, PrWritingStyle: normPrStyle, UpdatedAt: cf.updatedAt,
	}, nil
}

func validateUniqueSlice[T any](items []T, validate func(T, int) (T, error), keyFn func(T) string, dupLabel string) ([]T, error) {
	seen, out := make(map[string]bool, len(items)), make([]T, 0, len(items))
	for i, item := range items {
		norm, err := validate(item, i)
		if err != nil {
			return nil, err
		}
		k := keyFn(norm)
		if seen[k] {
			return nil, fmt.Errorf("validation error: duplicate %s %q", dupLabel, k)
		}
		seen[k], out = true, append(out, norm)
	}
	sort.Slice(out, func(i, j int) bool { return keyFn(out[i]) < keyFn(out[j]) })
	return out, nil
}

func parseAndValidateIncomingSnapshot(rawSnap json.RawMessage) (*validatedIncomingSnapshot, error) {
	if trimmed := strings.TrimSpace(string(rawSnap)); trimmed == "" || trimmed == "null" {
		return nil, errors.New("validation error: snapshot is required")
	}
	var generic any
	if json.Unmarshal(rawSnap, &generic) != nil {
		return nil, errors.New("validation error: snapshot must be a valid JSON object")
	}
	rootMap, ok := generic.(map[string]any)
	if !ok {
		return nil, errors.New("validation error: snapshot must be a JSON object")
	}
	if err := detectForbiddenSecretFields(rootMap, "snapshot"); err != nil {
		return nil, err
	}
	var snap SapSyncSnapshot
	if err := json.Unmarshal(rawSnap, &snap); err != nil {
		return nil, fmt.Errorf("validation error: invalid snapshot structure: %w", err)
	}
	if snap.SchemaVersion != sapSyncSchemaVersion {
		return nil, fmt.Errorf("validation error: unsupported schemaVersion %d (expected %d)", snap.SchemaVersion, sapSyncSchemaVersion)
	}
	var err error
	if snap.UpdatedAt, err = validateRFC3339Optional(snap.UpdatedAt, "snapshot.updatedAt"); err != nil {
		return nil, err
	}
	res := &validatedIncomingSnapshot{SettingFields: make(map[string]bool)}
	if rawSettings := rootMap["settings"]; rawSettings != nil {
		settingsMap, ok := rawSettings.(map[string]any)
		if !ok {
			return nil, errors.New("validation error: snapshot.settings must be an object")
		}
		res.HasSettings = true
		for k := range settingsMap {
			res.SettingFields[k] = true
		}
		if res.SettingFields["timeoutSeconds"] && (snap.Settings.TimeoutSeconds < 1 || snap.Settings.TimeoutSeconds > 300) {
			return nil, fmt.Errorf("validation error: settings.timeoutSeconds must be in 1..300 (got %d)", snap.Settings.TimeoutSeconds)
		}
		if res.SettingFields["mcpRoleProfile"] {
			if rp := strings.TrimSpace(snap.Settings.McpRoleProfile); rp != "" {
				if !allowedSyncRoleProfiles[rp] {
					return nil, fmt.Errorf("validation error: invalid settings.mcpRoleProfile %q", rp)
				}
				snap.Settings.McpRoleProfile = rp
			}
		}
		if res.SettingFields["mcpSpillThresholdBytes"] && snap.Settings.McpSpillThresholdBytes != nil && *snap.Settings.McpSpillThresholdBytes <= 0 {
			return nil, errors.New("validation error: settings.mcpSpillThresholdBytes must be positive")
		}
		if snap.Settings.DefaultGit != nil {
			if snap.Settings.DefaultGit = cloneGitChoice(snap.Settings.DefaultGit); snap.Settings.DefaultGit.ProjectID == "" {
				return nil, errors.New("validation error: settings.defaultGit.projectId must not be empty")
			}
		}
		if res.SettingFields["bugReporting"] && snap.Settings.BugReporting != nil {
			normCfg, err := bugreport.ValidateConfig(*snap.Settings.BugReporting)
			if err != nil {
				return nil, fmt.Errorf("validation error: settings.bugReporting: %w", err)
			}
			snap.Settings.BugReporting = &normCfg
		}
		if res.SettingFields["prWritingStyle"] && snap.Settings.PrWritingStyle != nil {
			normStyle, err := NormalizePrWritingStyle(*snap.Settings.PrWritingStyle)
			if err != nil {
				return nil, fmt.Errorf("validation error: settings.%s", strings.TrimPrefix(err.Error(), "validation error: "))
			}
			snap.Settings.PrWritingStyle = &normStyle
		}
	}
	if snap.Profiles, err = validateUniqueSlice(snap.Profiles, validateSyncProfile, func(p SapSyncProfile) string { return p.ID }, "profile id"); err != nil {
		return nil, err
	}
	if snap.ProjectSettings, err = validateUniqueSlice(snap.ProjectSettings, validateSyncProjectSetting, func(p SapSyncProjectSetting) string { return p.ProjectID }, "projectId"); err != nil {
		return nil, err
	}
	if rootMap["policies"] != nil {
		res.HasPolicies = true
		if snap.Policies, err = normalizePolicyForSync(snap.Policies); err != nil {
			return nil, err
		}
	} else {
		snap.Policies = nil
	}
	res.Snapshot = snap
	return res, nil
}

func incomingIsStrictlyNewer(inTS, localTS string) bool {
	if strings.TrimSpace(localTS) == "" {
		return true
	}
	if strings.TrimSpace(inTS) == "" {
		return false
	}
	tIn, errIn := time.Parse(time.RFC3339, strings.TrimSpace(inTS))
	tLocal, errLocal := time.Parse(time.RFC3339, strings.TrimSpace(localTS))
	return errLocal != nil || (errIn == nil && tIn.After(tLocal))
}

func syncProfileMatchesIncoming(local ProfileRecord, incoming SapSyncProfile) bool {
	lp := profileRecordToSync(local)
	for envKey, inEnv := range incoming.Environments {
		localEnv, ok := lp.Environments[envKey]
		if !ok {
			return false
		}
		localEnv.SecretRef, inEnv.SecretRef = nil, nil
		if !reflect.DeepEqual(localEnv, inEnv) {
			return false
		}
	}
	lp.UpdatedAt, incoming.UpdatedAt, lp.SecretRef, incoming.SecretRef, lp.Environments, incoming.Environments = "", "", nil, nil, nil, nil
	return reflect.DeepEqual(lp, incoming)
}

func syncProjectSettingsEqual(a, b SapSyncProjectSetting) bool {
	a.Transports, b.Transports = sortUniqueStrings(a.Transports, true), sortUniqueStrings(b.Transports, true)
	a.AllowedNamespaces, b.AllowedNamespaces = sortUniqueStrings(a.AllowedNamespaces, true), sortUniqueStrings(b.AllowedNamespaces, true)
	a.UpdatedAt, b.UpdatedAt = "", ""
	return reflect.DeepEqual(a, b)
}

func applySyncProfileScalarFields(dst *ProfileRecord, in SapSyncProfile) {
	dst.Label, dst.System, dst.Client, dst.BaseURL, dst.DefaultEnv = in.Label, in.System, in.Client, in.BaseURL, in.DefaultEnv
	dst.AllowedNamespaces, dst.Git, dst.ReadOnly, dst.AllowWrites = sortUniqueStrings(in.AllowedNamespaces, true), cloneGitChoice(in.Git), in.ReadOnly, clonePtr(in.AllowWrites)
	dst.DefaultCheckVariant = in.DefaultCheckVariant
	dst.ATCGateMode, dst.ATCGateThreshold, dst.ATCGateAction = in.ATCGateMode, in.ATCGateThreshold, in.ATCGateAction
	if in.UpdatedAt != "" {
		dst.UpdatedAt = FlexibleTimestamp(in.UpdatedAt)
	}
}

func syncProfileToNewRecord(in SapSyncProfile) ProfileRecord {
	envs := make(map[string]LandscapeEnvironment, len(in.Environments))
	for envKey, ev := range in.Environments {
		envs[envKey] = LandscapeEnvironment{Env: envKey, System: ev.System, Client: ev.Client, BaseURL: ev.BaseURL, Enabled: ev.Enabled, Capabilities: clonePtr(ev.Capabilities)}
	}
	rec := ProfileRecord{ID: in.ID, Environments: envs}
	applySyncProfileScalarFields(&rec, in)
	return normalizeLandscapeProfile(rec)
}

func mergeProfilePreservingSecrets(local ProfileRecord, in SapSyncProfile) ProfileRecord {
	merged := normalizeLandscapeProfile(local)
	applySyncProfileScalarFields(&merged, in)
	mergedEnvs := make(map[string]LandscapeEnvironment, len(merged.Environments)+len(in.Environments))
	for k, v := range merged.Environments {
		v.Capabilities = clonePtr(v.Capabilities)
		mergedEnvs[k] = v
	}
	for envKey, inEnv := range in.Environments {
		nextEnv, exists := mergedEnvs[envKey]
		if exists && !sameRoute(canonical.Route{BaseURL: nextEnv.BaseURL, System: nextEnv.System, Client: nextEnv.Client}, canonical.Route{BaseURL: inEnv.BaseURL, System: inEnv.System, Client: inEnv.Client}) {
			nextEnv.Verification = ""
		}
		nextEnv.Env, nextEnv.System, nextEnv.Client, nextEnv.BaseURL, nextEnv.Enabled = envKey, inEnv.System, inEnv.Client, inEnv.BaseURL, inEnv.Enabled
		if envKey == string(policy.EnvPRD) {
			if inEnv.Capabilities != nil {
				nextEnv.Capabilities = clonePtr(inEnv.Capabilities)
			} else if nextEnv.Capabilities == nil {
				def := policy.DefaultPRDCapabilities()
				nextEnv.Capabilities = &def
			}
		} else {
			nextEnv.Capabilities = nil
		}
		mergedEnvs[envKey] = nextEnv
	}
	merged.Environments = mergedEnvs
	return normalizeLandscapeProfile(merged)
}

type syncMergeTracker struct {
	strategy  string
	applied   []SapSyncChangeItem
	skipped   []SapSyncSkippedItem
	conflicts []SapSyncConflictItem
}

func (m *syncMergeTracker) applyItem(scope, id, action string) {
	m.applied = append(m.applied, SapSyncChangeItem{Scope: scope, ID: id, Action: action})
}
func (m *syncMergeTracker) skipItem(scope, id, reason string) {
	m.skipped = append(m.skipped, SapSyncSkippedItem{Scope: scope, ID: id, Reason: reason})
}
func (m *syncMergeTracker) shouldApplyUpdate(scope, id, inTS, localTS string) bool {
	switch m.strategy {
	case "prefer-local":
		m.conflicts = append(m.conflicts, SapSyncConflictItem{Scope: scope, ID: id, Resolution: "kept_local", Reason: "strategy_prefer_local"})
		m.skipItem(scope, id, "kept_local")
		return false
	case "prefer-incoming":
		m.conflicts = append(m.conflicts, SapSyncConflictItem{Scope: scope, ID: id, Resolution: "applied_incoming", Reason: "strategy_prefer_incoming"})
		return true
	default:
		if incomingIsStrictlyNewer(inTS, localTS) {
			return true
		}
		m.conflicts = append(m.conflicts, SapSyncConflictItem{Scope: scope, ID: id, Resolution: "kept_local", Reason: "local_newer_or_equal"})
		m.skipItem(scope, id, "kept_local")
		return false
	}
}

func (e *Engine) persistSyncImport(ctx context.Context, nextReg SettingsRegistry, nextSettings SapSyncGlobalSettings, nextProfiles []ProfileRecord, nextProjects []SapSyncProjectSetting, nextPolicies *policy.Policy, settingsChanged, projectsChanged, policiesChanged, timeoutChanged bool, affectedRoutes []canonical.Route) error {
	if err := e.settingsMgr.writeRegistry(ctx, nextReg); err != nil {
		return err
	}
	if settingsChanged && e.settingsStore != nil {
		for _, kv := range []struct {
			k  string
			v  any
			ok bool
		}{{"agentMcp", nextSettings.AgentMcp, true}, {"mcpRoleProfile", nextSettings.McpRoleProfile, nextSettings.McpRoleProfile != ""}, {"mcpSpillThresholdBytes", nextSettings.McpSpillThresholdBytes, nextSettings.McpSpillThresholdBytes != nil}} {
			if kv.ok {
				val := kv.v
				if p, isPtr := val.(*int); isPtr {
					val = *p
				}
				if err := e.settingsStore.Set(ctx, kv.k, val); err != nil {
					return err
				}
			}
		}
	}
	if projectsChanged {
		if err := e.saveProjectSettings(ctx, nextProjects); err != nil {
			return err
		}
	}
	if policiesChanged {
		if err := e.saveGlobalPolicies(ctx, nextPolicies); err != nil {
			return err
		}
	}
	if e.sapBridge != nil {
		routes := affectedRoutes
		if timeoutChanged {
			routes = nil
			for _, p := range nextProfiles {
				routes = append(routes, p.AllRoutes()...)
			}
		}
		for _, r := range routes {
			e.sapBridge.InvalidateRoute(r.BaseURL, r.System, r.Client)
		}
	}
	if settingsChanged {
		e.refreshBugReportConfig(ctx)
	}
	e.emitSettingsChanged(ctx, "sync")
	return nil
}

func (e *Engine) rpcSyncImportSnapshot(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	e.settingsMgr.mu.Lock()
	defer e.settingsMgr.mu.Unlock()
	env, err := decodeRPCChecked[struct {
		Snapshot         json.RawMessage `json:"snapshot"`
		Strategy         string          `json:"strategy,omitempty"`
		DryRun           bool            `json:"dryRun,omitempty"`
		ExpectedRevision *int            `json:"expectedRevision,omitempty"`
	}](raw, "validation error: invalid importSnapshot parameters")
	if err != nil {
		return nil, err
	}
	strategy := firstNonEmptyStr(env.Strategy, "merge")
	if strategy != "merge" && strategy != "prefer-incoming" && strategy != "prefer-local" {
		return nil, fmt.Errorf("validation error: unsupported merge strategy %q", strategy)
	}
	validated, err := parseAndValidateIncomingSnapshot(env.Snapshot)
	if err != nil {
		return nil, err
	}
	inSnap := validated.Snapshot
	cfg, err := e.settingsMgr.Load(ctx)
	if err != nil {
		return nil, err
	}
	if env.ExpectedRevision != nil && *env.ExpectedRevision != cfg.Registry.Revision {
		return nil, fmt.Errorf("conflict: expected revision %d, actual revision %d", *env.ExpectedRevision, cfg.Registry.Revision)
	}
	localSettings := e.loadSafeGlobalSettings(ctx, cfg)
	localProjects, err := e.loadProjectSettings(ctx)
	if err != nil {
		return nil, err
	}
	localPolicies, err := e.loadGlobalPolicies(ctx)
	if err != nil {
		return nil, err
	}
	regUpdatedAt := cfg.Registry.UpdatedAt.String()
	beforeSnap := buildSyncSnapshot(cfg.Registry.Revision, regUpdatedAt, localSettings, cfg.ProfileList, localProjects, localPolicies)
	mt := &syncMergeTracker{strategy: strategy, applied: []SapSyncChangeItem{}, skipped: []SapSyncSkippedItem{}, conflicts: []SapSyncConflictItem{}}
	nextSettings, nextReg := cloneGlobalSettings(localSettings), cfg.Registry
	nextReg.DefaultGit, nextReg.TimeoutSeconds, nextReg.BugReporting, nextReg.PrWritingStyle = cloneGitChoice(cfg.Registry.DefaultGit), clonePtr(cfg.Registry.TimeoutSeconds), cloneBugReportingConfig(cfg.Registry.BugReporting), clonePrWritingStyleConfig(cfg.Registry.PrWritingStyle)
	profilesByID := make(map[string]ProfileRecord, len(cfg.ProfileList)+len(inSnap.Profiles))
	for _, p := range cfg.ProfileList {
		profilesByID[p.ID] = normalizeLandscapeProfile(p)
	}
	projectsByID := make(map[string]SapSyncProjectSetting, len(localProjects)+len(inSnap.ProjectSettings))
	for _, ps := range localProjects {
		projectsByID[ps.ProjectID] = ps
	}
	nextPolicies := clonePolicy(localPolicies)
	var timeoutChanged, settingsChanged, projectsChanged, policiesChanged bool
	var affectedRoutes []canonical.Route

	if validated.HasSettings {
		candidate := cloneGlobalSettings(localSettings)
		for _, patch := range syncGlobalSettingPatches {
			if validated.SettingFields[patch.key] {
				patch.apply(&candidate, inSnap.Settings)
			}
		}
		if reflect.DeepEqual(localSettings, candidate) {
			mt.skipItem("settings", "global", "unchanged")
		} else if mt.shouldApplyUpdate("settings", "global", inSnap.UpdatedAt, regUpdatedAt) {
			timeoutChanged, nextSettings, settingsChanged = candidate.TimeoutSeconds != localSettings.TimeoutSeconds, candidate, true
			t := candidate.TimeoutSeconds
			nextReg.TimeoutSeconds, nextReg.DefaultGit, nextReg.BugReporting, nextReg.PrWritingStyle = &t, cloneGitChoice(candidate.DefaultGit), cloneBugReportingConfig(candidate.BugReporting), clonePrWritingStyleConfig(candidate.PrWritingStyle)
			mt.applyItem("settings", "global", "updated")
		}
	}
	for _, inProf := range inSnap.Profiles {
		if localProf, exists := profilesByID[inProf.ID]; !exists {
			created := syncProfileToNewRecord(inProf)
			profilesByID[created.ID], affectedRoutes = created, append(affectedRoutes, created.AllRoutes()...)
			mt.applyItem("profile", inProf.ID, "created")
		} else if syncProfileMatchesIncoming(localProf, inProf) {
			mt.skipItem("profile", inProf.ID, "unchanged")
		} else if mt.shouldApplyUpdate("profile", inProf.ID, firstNonEmptyStr(inProf.UpdatedAt, inSnap.UpdatedAt), firstNonEmptyStr(localProf.UpdatedAt.String(), regUpdatedAt)) {
			merged := mergeProfilePreservingSecrets(localProf, inProf)
			profilesByID[inProf.ID], affectedRoutes = merged, append(append(affectedRoutes, localProf.AllRoutes()...), merged.AllRoutes()...)
			mt.applyItem("profile", inProf.ID, "updated")
		}
	}
	for _, inPS := range inSnap.ProjectSettings {
		if localPS, exists := projectsByID[inPS.ProjectID]; !exists {
			projectsByID[inPS.ProjectID], projectsChanged = inPS, true
			mt.applyItem("projectSetting", inPS.ProjectID, "created")
		} else if syncProjectSettingsEqual(localPS, inPS) {
			mt.skipItem("projectSetting", inPS.ProjectID, "unchanged")
		} else if mt.shouldApplyUpdate("projectSetting", inPS.ProjectID, firstNonEmptyStr(inPS.UpdatedAt, inSnap.UpdatedAt), firstNonEmptyStr(localPS.UpdatedAt, regUpdatedAt)) {
			projectsByID[inPS.ProjectID], projectsChanged = inPS, true
			mt.applyItem("projectSetting", inPS.ProjectID, "updated")
		}
	}
	if validated.HasPolicies && inSnap.Policies != nil {
		switch {
		case localPolicies == nil:
			nextPolicies, policiesChanged = clonePolicy(inSnap.Policies), true
			mt.applyItem("policy", "global", "created")
		case reflect.DeepEqual(localPolicies, inSnap.Policies):
			mt.skipItem("policy", "global", "unchanged")
		case mt.shouldApplyUpdate("policy", "global", inSnap.UpdatedAt, regUpdatedAt):
			nextPolicies, policiesChanged = clonePolicy(inSnap.Policies), true
			mt.applyItem("policy", "global", "updated")
		}
	}
	nextProfiles := sortedMapValues(profilesByID, func(a, b ProfileRecord) bool { return a.ID < b.ID })
	nextProjects := sortedMapValues(projectsByID, func(a, b SapSyncProjectSetting) bool { return a.ProjectID < b.ProjectID })
	changed, revBefore, revAfter, nextUpdatedAt := len(mt.applied) > 0, cfg.Registry.Revision, cfg.Registry.Revision, regUpdatedAt
	if changed {
		revAfter, nextUpdatedAt = revBefore+1, time.Now().UTC().Format(time.RFC3339)
		nextReg.Revision, nextReg.UpdatedAt, nextReg.Profiles = revAfter, FlexibleTimestamp(nextUpdatedAt), nextProfiles
	}
	afterSnap := buildSyncSnapshot(revAfter, nextUpdatedAt, nextSettings, nextProfiles, nextProjects, nextPolicies)
	if changed && !env.DryRun {
		if err := e.persistSyncImport(ctx, nextReg, nextSettings, nextProfiles, nextProjects, nextPolicies, settingsChanged, projectsChanged, policiesChanged, timeoutChanged, affectedRoutes); err != nil {
			return nil, err
		}
		if e.notifier != nil {
			_ = e.notifier.Log("info", "SAP sync snapshot imported", map[string]any{
				"schemaVersion": sapSyncSchemaVersion, "revision": revAfter, "strategy": strategy,
				"appliedCount": len(mt.applied), "skippedCount": len(mt.skipped), "conflictCount": len(mt.conflicts),
			})
		}
	}
	return SapSyncImportResult{
		SchemaVersion: sapSyncSchemaVersion, DryRun: env.DryRun, Strategy: strategy, Changed: changed,
		RevisionBefore: revBefore, RevisionAfter: revAfter, DigestBefore: beforeSnap.Digest, DigestAfter: afterSnap.Digest,
		Applied: mt.applied, Skipped: mt.skipped, Conflicts: mt.conflicts,
		Summary: SapSyncImportSummary{AppliedCount: len(mt.applied), SkippedCount: len(mt.skipped), ConflictCount: len(mt.conflicts)}, Snapshot: afterSnap,
	}, nil
}
