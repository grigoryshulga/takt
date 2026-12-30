package engine

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/operations"
	"sap-ade-sidecar/internal/sap"
	"sap-ade-sidecar/internal/views"
)

type LandscapeEnvironment struct {
	Env            string                  `json:"env"`
	System         string                  `json:"system"`
	Client         string                  `json:"client"`
	BaseURL        string                  `json:"baseUrl"`
	Enabled        bool                    `json:"enabled"`
	DatagenStandID string                  `json:"datagenStandId,omitempty"`
	CredentialKey  string                  `json:"credentialKey,omitempty"`
	UserFile       string                  `json:"userFile,omitempty"`
	PasswordFile   string                  `json:"passwordFile,omitempty"`
	Verification   string                  `json:"verification,omitempty"`
	Capabilities   *policy.EnvCapabilities `json:"capabilities,omitempty"`
	Credentials    *CredentialPair         `json:"-"`
}
type PublicLandscapeEnvironment struct {
	Env            string                 `json:"env"`
	System         string                 `json:"system"`
	Client         string                 `json:"client"`
	BaseURL        string                 `json:"baseUrl"`
	Enabled        bool                   `json:"enabled"`
	DatagenStandID string                 `json:"datagenStandId,omitempty"`
	AccessMode     string                 `json:"accessMode"`
	Writable       bool                   `json:"writable"`
	UserFile       string                 `json:"userFile,omitempty"`
	PasswordFile   string                 `json:"passwordFile,omitempty"`
	Verification   string                 `json:"verification,omitempty"`
	CredentialMode string                 `json:"credentialMode"`
	Capabilities   policy.EnvCapabilities `json:"capabilities"`
}
type DatagenTarget struct {
	Available bool   `json:"available"`
	StandID   string `json:"standId"`
	TargetEnv string `json:"targetEnv,omitempty"`
	Reason    string `json:"reason,omitempty"`
}
type envDraftInput struct {
	Env            string                  `json:"env,omitempty"`
	System         string                  `json:"system,omitempty"`
	Client         string                  `json:"client,omitempty"`
	BaseURL        string                  `json:"baseUrl,omitempty"`
	Enabled        *bool                   `json:"enabled,omitempty"`
	DatagenStandID *string                 `json:"datagenStandId,omitempty"`
	Credentials    *CredentialPair         `json:"credentials,omitempty"`
	UserFile       *string                 `json:"userFile,omitempty"`
	PasswordFile   *string                 `json:"passwordFile,omitempty"`
	Capabilities   *policy.EnvCapabilities `json:"capabilities,omitempty"`
}
type ResolvedLandscapeTarget struct {
	Env          policy.Environment
	Profile      views.Profile
	Capabilities policy.EnvCapabilities
	Environment  LandscapeEnvironment
	ProfileRec   *ProfileRecord
}
type (
	targetEnvCtxKey  struct{}
	targetEnvRequest struct{ rawEnv, toolOrRPC string }
)

func withTargetEnv(ctx context.Context, rawTargetEnv, toolOrRPC string) context.Context {
	if trimmed := strings.TrimSpace(rawTargetEnv); trimmed != "" {
		return context.WithValue(ctx, targetEnvCtxKey{}, targetEnvRequest{trimmed, strings.TrimSpace(toolOrRPC)})
	}
	return ctx
}
func targetEnvFromContext(ctx context.Context) (string, string, bool) {
	if ctx == nil {
		return "", "", false
	}
	req, ok := ctx.Value(targetEnvCtxKey{}).(targetEnvRequest)
	return req.rawEnv, req.toolOrRPC, ok && strings.TrimSpace(req.rawEnv) != ""
}
func parseTargetEnv(raw string) (policy.Environment, bool, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", false, nil
	}
	env, ok := policy.NormalizeEnvironment(trimmed)
	if !ok {
		return "", true, &policy.PolicyDeniedError{
			Message: fmt.Sprintf("Неизвестный целевой контур %q. Допустимы: DEV, DEV_DATA, SAND, TEST, PRD. [%s]", trimmed, policy.CodeLandscapeEnvMissing),
			SAPCode: policy.CodeLandscapeEnvMissing, PolicyDecision: policy.DecisionDeny,
		}
	}
	return env, true, nil
}

func normalizeLandscapeProfile(p ProfileRecord) ProfileRecord {
	if normTier, ok := policy.NormalizeEnvironment(p.Tier); ok {
		p.Tier = string(normTier)
	}
	if len(p.Environments) == 0 {
		env := inferSingleProfileEnv(p)
		if !policy.IsValidEnvironment(string(env)) {
			p.Environments, p.DefaultEnv = map[string]LandscapeEnvironment{}, string(policy.EnvUnknown)
			return p
		}
		entry := LandscapeEnvironment{
			Env: string(env), System: p.System, Client: p.Client, BaseURL: p.BaseURL, Enabled: true,
			CredentialKey: p.CredentialKey, UserFile: p.UserFile, PasswordFile: p.PasswordFile, Verification: p.Verification,
			Capabilities: prdCapabilitiesOrDefault(env, nil), Credentials: p.Credentials,
		}
		p.Environments, p.DefaultEnv = map[string]LandscapeEnvironment{string(env): entry}, string(env)
		return p
	}
	normalized := make(map[string]LandscapeEnvironment, len(p.Environments))
	for rawKey, entry := range p.Environments {
		keyStr := firstNonEmptyStr(rawKey, entry.Env)
		env, ok := policy.NormalizeEnvironment(keyStr)
		if !ok {
			continue
		}
		entry.Env, entry.System, entry.Client, entry.BaseURL = string(env), firstNonEmptyStr(entry.System, p.System), firstNonEmptyStr(entry.Client, p.Client), firstNonEmptyStr(entry.BaseURL, p.BaseURL)
		entry.Capabilities = prdCapabilitiesOrDefault(env, entry.Capabilities)
		if _, exists := normalized[string(env)]; !exists || strings.EqualFold(keyStr, string(env)) {
			normalized[string(env)] = entry
		}
	}
	p.Environments = normalized
	primaryEnv := resolvePrimaryEnvKey(p)
	p.DefaultEnv = string(primaryEnv)
	if primary, ok := p.Environments[string(primaryEnv)]; ok {
		p.System, p.Client, p.BaseURL = primary.System, primary.Client, primary.BaseURL
		if primary.CredentialKey == "" && p.CredentialKey != "" && primary.UserFile == "" && primary.PasswordFile == "" {
			primary.CredentialKey = p.CredentialKey
			p.Environments[string(primaryEnv)] = primary
		} else {
			p.CredentialKey = primary.CredentialKey
		}
		p.UserFile, p.PasswordFile, p.Verification = primary.UserFile, primary.PasswordFile, primary.Verification
		if primary.Credentials != nil {
			p.Credentials = primary.Credentials
		} else if p.Credentials != nil {
			primary.Credentials = p.Credentials
			p.Environments[string(primaryEnv)] = primary
		}
	}
	return p
}

func inferSingleProfileEnv(p ProfileRecord) policy.Environment {
	for _, raw := range []string{p.DefaultEnv, p.Tier} {
		if trimmed := strings.TrimSpace(raw); trimmed != "" {
			if norm, ok := policy.NormalizeEnvironment(trimmed); ok {
				return norm
			}
			return policy.EnvUnknown
		}
	}
	return policy.ResolveSapEnvironment(&policy.ProfileInfo{ID: p.ID, Label: p.Label, System: p.System, Client: p.Client, Tier: p.Tier})
}

func resolvePrimaryEnvKey(p ProfileRecord) policy.Environment {
	if rawDef := strings.TrimSpace(p.DefaultEnv); rawDef != "" {
		if def, ok := policy.NormalizeEnvironment(rawDef); ok && hasKey(p.Environments, string(def)) {
			return def
		}
		return policy.EnvUnknown
	}
	for _, enabledOnly := range []bool{true, false} {
		for _, env := range policy.AllEnvironments {
			if entry, exists := p.Environments[string(env)]; exists && (!enabledOnly || entry.Enabled) {
				return env
			}
		}
	}
	return policy.EnvUnknown
}

func (p ProfileRecord) PrimaryEnv() policy.Environment {
	return resolvePrimaryEnvKey(normalizeLandscapeProfile(p))
}
func (p ProfileRecord) AvailableEnvs() []string {
	norm := normalizeLandscapeProfile(p)
	out := make([]string, 0, len(norm.Environments))
	for _, env := range policy.AllEnvironments {
		if entry, ok := norm.Environments[string(env)]; ok && entry.Enabled && strings.TrimSpace(entry.BaseURL) != "" {
			out = append(out, string(env))
		}
	}
	return out
}
func (p ProfileRecord) Environment(env policy.Environment) (LandscapeEnvironment, bool) {
	if normEnv, ok := policy.NormalizeEnvironment(string(env)); ok {
		entry, exists := normalizeLandscapeProfile(p).Environments[string(normEnv)]
		return entry, exists
	}
	return LandscapeEnvironment{}, false
}
func (p ProfileRecord) EffectiveCapabilities(env policy.Environment) policy.EnvCapabilities {
	normEnv, ok := policy.NormalizeEnvironment(string(env))
	if !ok {
		return policy.EnvCapabilities{}
	}
	switch normEnv {
	case policy.EnvDEV, policy.EnvSAND, policy.EnvTEST:
		return policy.FullReadCapabilities()
	case policy.EnvDevData:
		return policy.DefaultDevDataCapabilities()
	default:
		if entry, exists := p.Environment(policy.EnvPRD); exists && entry.Capabilities != nil {
			return *entry.Capabilities
		}
		return policy.DefaultPRDCapabilities()
	}
}
func (p ProfileRecord) AllCredentialKeys() []string {
	raw := make([]string, 0, 1+len(p.Environments))
	raw = append(raw, p.CredentialKey)
	for _, entry := range p.Environments {
		raw = append(raw, entry.CredentialKey)
	}
	return uniqueStrings(raw, true, false)
}
func (p ProfileRecord) AllRoutes() []canonical.Route {
	seen := map[string]bool{}
	var routes []canonical.Route
	add := func(baseURL, system, client string) {
		if strings.TrimSpace(baseURL) == "" && strings.TrimSpace(system) == "" {
			return
		}
		if key := strings.TrimRight(strings.TrimSpace(baseURL), "/") + "|" + strings.TrimSpace(system) + "|" + strings.TrimSpace(client); !seen[key] {
			seen[key], routes = true, append(routes, canonical.Route{BaseURL: baseURL, System: system, Client: client})
		}
	}
	add(p.BaseURL, p.System, p.Client)
	for _, entry := range p.Environments {
		add(entry.BaseURL, entry.System, entry.Client)
	}
	return routes
}
func credentialModeForKey(key string) string {
	if key != "" {
		return "stored"
	}
	return "files"
}
func (p ProfileRecord) ToPublicEnvironments() map[string]PublicLandscapeEnvironment {
	norm := normalizeLandscapeProfile(p)
	out := make(map[string]PublicLandscapeEnvironment, len(norm.Environments))
	for _, env := range policy.AllEnvironments {
		if entry, ok := norm.Environments[string(env)]; ok {
			out[string(env)] = PublicLandscapeEnvironment{
				Env: string(env), System: entry.System, Client: entry.Client, BaseURL: entry.BaseURL, Enabled: entry.Enabled,
				DatagenStandID: strings.TrimSpace(entry.DatagenStandID),
				AccessMode:     policy.AccessModeForEnv(env), Writable: policy.IsWriteAllowedOnEnv(env) && entry.Enabled && !norm.ReadOnly && (norm.AllowWrites == nil || *norm.AllowWrites),
				UserFile: entry.UserFile, PasswordFile: entry.PasswordFile, Verification: entry.Verification,
				CredentialMode: credentialModeForKey(entry.CredentialKey), Capabilities: norm.EffectiveCapabilities(env),
			}
		}
	}
	return out
}
func (p ProfileRecord) ToPublicProfile() PublicProfile {
	norm := normalizeLandscapeProfile(p)
	effThreshold, effAction := resolveProfileATCPolicy(norm.ATCGateMode, norm.ATCGateThreshold, norm.ATCGateAction)
	return PublicProfile{
		ID: norm.ID, Label: norm.Label, System: norm.System, Client: norm.Client, BaseURL: norm.BaseURL,
		UserFile: norm.UserFile, PasswordFile: norm.PasswordFile, AllowedNamespaces: norm.AllowedNamespaces,
		Verification: norm.Verification, Git: norm.Git,
		ATCGateMode: policyToLegacyATCGateMode(effThreshold, effAction), ATCGateThreshold: effThreshold,
		ATCGateAction: effAction, DefaultCheckVariant: norm.DefaultCheckVariant, CredentialMode: credentialModeForKey(norm.CredentialKey),
		DefaultEnv: string(norm.PrimaryEnv()), AvailableEnvs: norm.AvailableEnvs(), Environments: norm.ToPublicEnvironments(),
	}
}

func (m *SettingsManager) CredentialsForEnvironment(ctx context.Context, envRec LandscapeEnvironment, silent bool) (LandscapeEnvironment, error) {
	if envRec.Credentials != nil {
		return envRec, nil
	}
	creds, err := m.resolveStoredCredentials(ctx, envRec.CredentialKey, silent)
	if err != nil {
		return LandscapeEnvironment{}, err
	}
	if creds != nil {
		envRec.Credentials = creds
	}
	return envRec, nil
}
func (m *SettingsManager) clientSpecForEnvironment(ctx context.Context, envRec LandscapeEnvironment, allowedNamespaces []string, timeoutMs int) (sap.ClientSpec, error) {
	resolved, err := m.CredentialsForEnvironment(ctx, envRec, false)
	if err != nil {
		return sap.ClientSpec{}, err
	}
	user, pass, err := resolveCredsOrFiles(resolved.Credentials, resolved.UserFile, resolved.PasswordFile)
	if err != nil {
		return sap.ClientSpec{}, err
	}
	return buildClientSpec(resolved.BaseURL, resolved.System, resolved.Client, resolved.Env, user, pass, allowedNamespaces, timeoutMs), nil
}

func buildEnvironmentDraft(env policy.Environment, input envDraftInput, prior *LandscapeEnvironment, fallbackSystem string) (LandscapeEnvironment, *CredentialPair, error) {
	var priorSys, priorClient, priorURL, priorStandID, priorKey, priorUser, priorPass string
	if prior != nil {
		priorSys, priorClient, priorURL, priorStandID, priorKey, priorUser, priorPass = prior.System, prior.Client, prior.BaseURL, prior.DatagenStandID, prior.CredentialKey, prior.UserFile, prior.PasswordFile
	}
	system, client, baseURL := firstNonEmptyStr(input.System, priorSys, fallbackSystem), firstNonEmptyStr(input.Client, priorClient), firstNonEmptyStr(input.BaseURL, priorURL)
	if !profileSystemRe.MatchString(system) || !profileClientRe.MatchString(client) {
		return LandscapeEnvironment{}, nil, fmt.Errorf("Для контура %s укажите ID системы и клиент из трёх цифр.", env)
	}
	normURL, err := canonical.GatewayURL(baseURL, false)
	if err != nil {
		return LandscapeEnvironment{}, nil, err
	}
	enabled := true
	if input.Enabled != nil {
		enabled = *input.Enabled
	} else if prior != nil {
		enabled = prior.Enabled
	}
	datagenStandID := strings.TrimSpace(priorStandID)
	if input.DatagenStandID != nil {
		datagenStandID = strings.TrimSpace(*input.DatagenStandID)
	}
	rec := LandscapeEnvironment{Env: string(env), System: system, Client: client, BaseURL: normURL, Enabled: enabled, DatagenStandID: datagenStandID}
	if prior != nil && baseURL == prior.BaseURL {
		rec.BaseURL = prior.BaseURL
	}
	if env == policy.EnvPRD {
		var priorCaps *policy.EnvCapabilities
		if prior != nil {
			priorCaps = prior.Capabilities
		}
		if input.Capabilities != nil {
			rec.Capabilities = clonePtr(input.Capabilities)
		} else {
			rec.Capabilities = prdCapabilitiesOrDefault(env, priorCaps)
		}
	}
	credKey, userFile, passFile, creds, err := resolveFileOrKeyCreds(input.Credentials, input.UserFile, input.PasswordFile, priorKey, priorUser, priorPass,
		fmt.Sprintf("Для контура %s укажите логин/пароль или абсолютные пути к файлам учётных данных SAP.", env))
	if err != nil {
		return LandscapeEnvironment{}, nil, err
	}
	rec.CredentialKey, rec.UserFile, rec.PasswordFile = credKey, userFile, passFile
	return rec, creds, nil
}

func (e *Engine) resolveLandscapeEnv(ctx context.Context, prof *ProfileRecord, rawTargetEnv string) (*ResolvedLandscapeTarget, error) {
	if prof == nil {
		return nil, errors.New(msgThreadProfileNotBound)
	}
	normProf := normalizeLandscapeProfile(*prof)
	targetEnv, explicit, err := parseTargetEnv(rawTargetEnv)
	if err != nil {
		return nil, err
	}
	if !explicit {
		if targetEnv = normProf.PrimaryEnv(); !policy.IsValidEnvironment(string(targetEnv)) {
			return nil, policy.NewLandscapeEnvUnknownError(normProf.ID, "")
		}
	}
	envRec, ok := normProf.Environment(targetEnv)
	if !ok || !envRec.Enabled {
		return nil, policy.NewLandscapeEnvNotConfiguredError(normProf.ID, targetEnv)
	}
	if envRec.Credentials == nil && targetEnv == normProf.PrimaryEnv() && normProf.Credentials != nil && envRec.CredentialKey == normProf.CredentialKey {
		envRec.Credentials = normProf.Credentials
	}
	if envRec.Credentials == nil && envRec.CredentialKey != "" && e.settingsMgr != nil {
		if envRec, err = e.settingsMgr.CredentialsForEnvironment(ctx, envRec, false); err != nil {
			return nil, err
		}
	}
	var user, pass string
	if envRec.Credentials != nil {
		user, pass = envRec.Credentials.User, envRec.Credentials.Password
	} else {
		if envRec.UserFile != "" {
			if user, err = readCredentialFile(envRec.UserFile); err != nil {
				return nil, err
			}
		}
		if envRec.PasswordFile != "" {
			if pass, err = readCredentialFile(envRec.PasswordFile); err != nil {
				return nil, err
			}
		}
	}
	allowWrites := normProf.AllowWrites
	if !policy.IsWriteAllowedOnEnv(targetEnv) {
		f := false
		allowWrites = &f
	}
	vp := views.Profile{
		ID: normProf.ID, Label: normProf.Label, System: envRec.System, Client: envRec.Client, BaseURL: envRec.BaseURL,
		Env: string(targetEnv), Tier: string(targetEnv), ReadOnly: normProf.ReadOnly || !policy.IsWriteAllowedOnEnv(targetEnv),
		AllowWrites: allowWrites, User: user, Password: pass, AllowedNamespaces: normalizeNamespaceSet(normProf.AllowedNamespaces),
		Timeout: e.settingsTimeoutDuration(ctx),
	}
	return &ResolvedLandscapeTarget{Env: targetEnv, Profile: vp, Capabilities: normProf.EffectiveCapabilities(targetEnv), Environment: envRec, ProfileRec: &normProf}, nil
}

func (e *Engine) resolveReadTarget(ctx context.Context, prof *ProfileRecord, rawTargetEnv, toolOrRPC string) (*ResolvedLandscapeTarget, error) {
	target, err := e.resolveLandscapeEnv(ctx, prof, rawTargetEnv)
	if err != nil {
		return nil, err
	}
	return target, policy.AssertLandscapeReadAllowed(target.Env, target.Capabilities, toolOrRPC)
}

func (e *Engine) assertWriteTargetAllowed(prof *ProfileRecord, rawTargetEnv, operation string) error {
	if strings.TrimSpace(rawTargetEnv) != "" {
		env, _, err := parseTargetEnv(rawTargetEnv)
		if err != nil {
			return err
		}
		if err := policy.AssertLandscapeWriteAllowed(env, operation); err != nil {
			return err
		}
	}
	if prof == nil {
		return policy.NewLandscapeEnvUnknownError("", operation)
	}
	norm := normalizeLandscapeProfile(*prof)
	if primary := norm.PrimaryEnv(); !policy.IsValidEnvironment(string(primary)) {
		return policy.NewLandscapeEnvUnknownError(norm.ID, operation)
	} else {
		return policy.AssertLandscapeWriteAllowed(primary, operation)
	}
}

func (t *ResolvedLandscapeTarget) toOperationsContext(rc *ResolvedContext) *operations.WorkspaceContext {
	if rc == nil || t == nil {
		return nil
	}
	opCtx := rc.toOperationsContext()
	if opCtx == nil {
		return nil
	}
	env := string(t.Env)
	opProfile := &operations.ProfileConfig{
		ID: t.Profile.ID, Label: t.Profile.Label, System: t.Profile.System, Client: t.Profile.Client, BaseURL: t.Profile.BaseURL,
		Env: env, Environment: env, Tier: env, Credentials: diagnostics.Credentials{User: t.Profile.User, Password: t.Profile.Password},
		UserFile: t.Environment.UserFile, PasswordFile: t.Environment.PasswordFile, Verification: t.Environment.Verification,
	}
	if t.ProfileRec != nil {
		opProfile.AllowedNamespaces = t.ProfileRec.AllowedNamespaces
		opProfile.ATCGateMode, opProfile.ATCGateThreshold, opProfile.ATCGateAction, opProfile.DefaultCheckVariant =
			t.ProfileRec.ATCGateMode, t.ProfileRec.ATCGateThreshold, t.ProfileRec.ATCGateAction, t.ProfileRec.DefaultCheckVariant
	}
	opCtx.Profile = opProfile
	return opCtx
}

var (
	datagenPrdStandRe  = regexp.MustCompile(`(?i)(?:^|[-_./])(prd|prod|production|прод|[a-z][0-9]p|[a-z]p[0-9]|p[0-9]{2})(?:$|[-_./])`)
	datagenClient100Re = regexp.MustCompile(`(?i)-100$`)
)

func isDatagenForbiddenPRDSystem(system, standID string) bool {
	if trimmedSys := strings.TrimSpace(system); trimmedSys != "" {
		if policy.ResolveSapEnvironment(&policy.ProfileInfo{System: trimmedSys}) == policy.EnvPRD ||
			datagenPrdStandRe.MatchString(trimmedSys) {
			return true
		}
	}
	if trimmedStand := strings.TrimSpace(standID); trimmedStand != "" && datagenPrdStandRe.MatchString(trimmedStand) {
		return true
	}
	return false
}

func resolveDatagenStandIDFromEntry(entry LandscapeEnvironment) string {
	if explicit := strings.TrimSpace(entry.DatagenStandID); explicit != "" {
		return explicit
	}
	sys := strings.ToLower(strings.TrimSpace(entry.System))
	client := strings.ToLower(strings.TrimSpace(entry.Client))
	if sys == "" || client == "" {
		return ""
	}
	return sys + "-" + client
}

// ResolveDatagenTarget maps a Takt SAP landscape profile and active environment to a Datagen standId.
// PRD contours and PRD-identified systems/stand overrides fail closed; DEV always routes to DEV_DATA and never to code client 100.
func ResolveDatagenTarget(prof ProfileRecord, activeEnv policy.Environment) DatagenTarget {
	norm := normalizeLandscapeProfile(prof)
	env := activeEnv
	if raw := strings.TrimSpace(string(activeEnv)); raw != "" {
		normalized, ok := policy.NormalizeEnvironment(raw)
		if !ok {
			return DatagenTarget{Available: false, Reason: "ENV_UNKNOWN"}
		}
		env = normalized
	} else {
		env = norm.PrimaryEnv()
	}
	if !policy.IsValidEnvironment(string(env)) {
		return DatagenTarget{Available: false, Reason: "ENV_UNKNOWN"}
	}
	if env == policy.EnvPRD {
		return DatagenTarget{Available: false, Reason: "PRD_FORBIDDEN"}
	}

	targetEnv := env
	if env == policy.EnvDEV {
		targetEnv = policy.EnvDevData
	}

	entry, ok := norm.Environment(targetEnv)
	if !ok || !entry.Enabled {
		if env == policy.EnvDEV {
			return DatagenTarget{Available: false, Reason: "DEV_DATA_NOT_CONFIGURED"}
		}
		return DatagenTarget{Available: false, Reason: "ENV_NOT_CONFIGURED"}
	}
	standID := resolveDatagenStandIDFromEntry(entry)
	if isDatagenForbiddenPRDSystem(entry.System, standID) {
		return DatagenTarget{Available: false, Reason: "PRD_FORBIDDEN"}
	}
	if standID == "" || (targetEnv == policy.EnvDevData && datagenClient100Re.MatchString(standID)) {
		if env == policy.EnvDEV || targetEnv == policy.EnvDevData {
			return DatagenTarget{Available: false, Reason: "DEV_DATA_NOT_CONFIGURED"}
		}
		return DatagenTarget{Available: false, Reason: "STAND_ID_UNRESOLVED"}
	}
	return DatagenTarget{
		Available: true,
		StandID:   standID,
		TargetEnv: string(targetEnv),
	}
}
