package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"sap-ade-sidecar/internal/bugreport"
	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/protocol"
)

const (
	msgSettingsProfileNotFound = "Профиль SAP больше не найден. Обновите настройки."
	errCodeProfileInUse        = "PROFILE_IN_USE"
)

func (e *Engine) registerSettingsRPCs() {
	e.registerRPCMap(map[string]rpcHandler{
		"sap.settings": e.rpcSettings, "sap.settingsSaveProfile": e.rpcSettingsSaveProfile,
		"sap.settingsSaveEnvironment": e.rpcSettingsSaveEnvironment, "sap.settingsDeleteEnvironment": e.rpcSettingsDeleteEnvironment,
		"sap.settingsDeleteProfile": e.rpcSettingsDeleteProfile, "sap.settingsDuplicateProfile": e.rpcSettingsDuplicateProfile,
		"sap.settingsSetDefault": e.rpcSettingsSetDefault, "sap.settingsSetAdapter": e.rpcSettingsSetAdapter,
		"sap.settingsSetAgentMcp": e.rpcSettingsSetAgentMcp, "sap.settingsSetBugReporting": e.rpcSettingsSetBugReporting,
		"sap.settingsSetPrWritingStyle": e.rpcSettingsSetPrWritingStyle, "sap.settingsImport": e.rpcSettingsImport,
		"sap.settingsCatalog": e.rpcSettingsCatalog, "sap.settingsBranches": e.rpcSettingsBranches, "sap.settingsTest": e.rpcSettingsTest,
	})
}

func (e *Engine) loadSettingsForMutation(ctx context.Context, revision *int) (*LoadedSettings, ProjectsCatalog, error) {
	cfg, err := e.settingsMgr.Load(ctx)
	if err != nil {
		return nil, ProjectsCatalog{}, err
	}
	catalog, err := e.settingsMgr.Projects(ctx)
	if err != nil {
		return nil, ProjectsCatalog{}, err
	}
	if revision != nil && *revision != cfg.Registry.Revision {
		return nil, ProjectsCatalog{}, errors.New("Настройки изменились в другом окне. Обновите их перед сохранением.")
	}
	return cfg, catalog, nil
}

func (e *Engine) withSettingsLock(ctx context.Context, revision *int, drain bool, fn func(*LoadedSettings, ProjectsCatalog) (any, error)) (any, error) {
	e.settingsMgr.mu.Lock()
	defer e.settingsMgr.mu.Unlock()
	if drain {
		e.settingsMgr.drainSecretCleanup(ctx)
	}
	cfg, catalog, err := e.loadSettingsForMutation(ctx, revision)
	if err != nil {
		return nil, err
	}
	return fn(cfg, catalog)
}

func (e *Engine) requireSettingsProtection(ctx context.Context) error {
	if !e.settingsMgr.protection(ctx) {
		return fmt.Errorf("Защищённое хранилище %s недоступно. Разблокируйте системное хранилище паролей.", e.hostName)
	}
	return nil
}

func (e *Engine) stageSecretKey(ctx context.Context, reg *SettingsRegistry, staged map[string]struct{}, creds CredentialPair) (string, error) {
	key := "sap-login-" + uuid.NewString()
	if err := e.settingsMgr.stageSecret(ctx, reg, key, creds); err != nil {
		e.settingsMgr.drainSecretCleanup(ctx)
		return "", err
	}
	staged[key] = struct{}{}
	return key, nil
}

func (e *Engine) testEnvConnection(ctx context.Context, env LandscapeEnvironment, allowedNS []string, timeoutMs int) error {
	spec, err := e.settingsMgr.clientSpecForEnvironment(ctx, env, allowedNS, timeoutMs)
	if err != nil {
		return err
	}
	return e.sapBridge.TestConnection(ctx, spec)
}

func (e *Engine) invalidateProfileAndRoutes(p ProfileRecord) {
	e.sapBridge.InvalidateProfile(p.ID)
	for _, r := range p.AllRoutes() {
		e.sapBridge.InvalidateRouteCaches(r.BaseURL, r.System, r.Client)
	}
}

func upsertProfileInList(list []ProfileRecord, next ProfileRecord) []ProfileRecord {
	profiles := append([]ProfileRecord(nil), list...)
	if idx := slices.IndexFunc(profiles, func(p ProfileRecord) bool { return p.ID == next.ID }); idx >= 0 {
		profiles[idx] = next
		return profiles
	}
	return append(profiles, next)
}

func filterSecretCleanup(existing []string, keepNew map[string]struct{}, extra ...string) []string {
	out := make([]string, 0, len(existing)+len(extra))
	for _, k := range existing {
		if _, isNew := keepNew[k]; !isNew {
			out = append(out, k)
		}
	}
	return append(out, extra...)
}

func sameEnvCredsAndRoute(next LandscapeEnvironment, creds *CredentialPair, prior *LandscapeEnvironment) bool {
	return prior != nil && creds == nil &&
		next.CredentialKey == prior.CredentialKey && next.UserFile == prior.UserFile && next.PasswordFile == prior.PasswordFile &&
		sameRoute(canonical.Route{BaseURL: next.BaseURL, System: next.System, Client: next.Client}, canonical.Route{BaseURL: prior.BaseURL, System: prior.System, Client: prior.Client})
}

func resolveVerification(verify, sameCreds bool, priorVer string) string {
	if verify {
		return "verified"
	}
	if sameCreds {
		return priorVer
	}
	return "unverified"
}

func (e *Engine) commitSettingsChange(ctx context.Context, cfg *LoadedSettings, catalog ProjectsCatalog, reg SettingsRegistry) (SettingsSnapshot, error) {
	reg.Revision, reg.UpdatedAt = cfg.Registry.Revision+1, FlexibleTimestamp(time.Now().UTC().Format(time.RFC3339))
	if err := e.settingsMgr.writeRegistry(ctx, reg); err != nil {
		return SettingsSnapshot{}, err
	}
	updated, err := e.settingsMgr.Load(ctx)
	if err != nil {
		return SettingsSnapshot{}, err
	}
	return e.settingsMgr.Snapshot(ctx, updated, catalog), nil
}

func (e *Engine) rpcSettings(ctx context.Context, _ json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	if snap, ok := e.settingsMgr.getCachedSnapshot(); ok {
		return snap, nil
	}
	gen := e.settingsMgr.snapshotGeneration()
	cfg, catalog, err := e.loadSettingsForMutation(ctx, nil)
	if err != nil {
		return nil, err
	}
	snap := e.settingsMgr.Snapshot(ctx, cfg, catalog)
	e.settingsMgr.setCachedSnapshot(gen, snap)
	return snap, nil
}

func (e *Engine) rpcSettingsSetAgentMcp(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in, err := decodeRPCChecked[struct{ Enabled *bool }](raw, "Выберите состояние MCP для агентов.")
	if err != nil || in.Enabled == nil {
		return nil, errors.New("Выберите состояние MCP для агентов.")
	}
	if e.settingsStore != nil {
		if err := e.settingsStore.Set(ctx, "agentMcp", *in.Enabled); err != nil {
			return nil, err
		}
	}
	e.emitSettingsChanged(ctx, "agentMcp")
	return map[string]any{"enabled": *in.Enabled}, nil
}

func (e *Engine) rpcSettingsCatalog(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in, err := decodeRPCChecked[struct {
		BaseURL string `json:"baseUrl"`
		Refresh *bool  `json:"refresh"`
	}](raw, "Укажите URL шлюза sap-mcp.")
	if err != nil {
		return nil, err
	}
	normURL, err := canonical.GatewayURL(in.BaseURL, false)
	if err != nil {
		return nil, err
	}
	systems, err := e.sapBridge.Catalog(ctx, normURL, in.Refresh == nil || *in.Refresh)
	return map[string]any{"systems": systems}, err
}

func (e *Engine) rpcSettingsBranches(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct{ ProjectID string }](raw)
	catalog, err := e.settingsMgr.Projects(ctx)
	if err != nil {
		return nil, err
	}
	projPath := ""
	if idx := slices.IndexFunc(catalog.Projects, func(p protocol.ProjectRef) bool { return p.ID == in.ProjectID }); idx >= 0 {
		projPath = catalog.Projects[idx].Path
	}
	branches, cur, err := ProjectBranches(ctx, projPath)
	return map[string]any{"branches": branches, "currentBranch": cur}, err
}

func (e *Engine) rpcSettingsTest(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in, err := decodeRPCChecked[struct {
		Profile     *profileDraftInput `json:"profile"`
		ProfileID   string             `json:"profileId"`
		Env         string             `json:"env"`
		TargetEnv   string             `json:"targetEnv"`
		Environment *envDraftInput     `json:"environment"`
	}](raw, "Некорректные параметры профиля SAP.")
	if err != nil {
		return nil, err
	}
	cfg, err := e.settingsMgr.Load(ctx)
	if err != nil {
		return nil, err
	}
	envHint := ""
	if in.Environment != nil {
		envHint = in.Environment.Env
	}
	if rawEnv := firstNonEmptyStr(in.Env, in.TargetEnv, envHint); in.Environment != nil || (rawEnv != "" && in.Profile == nil) {
		normEnv, ok := policy.NormalizeEnvironment(rawEnv)
		if !ok {
			return nil, errors.New("Укажите корректный контур SAP: DEV, DEV_DATA, SAND, TEST или PRD.")
		}
		profID := strings.TrimSpace(in.ProfileID)
		if profID == "" && in.Profile != nil {
			profID = strings.TrimSpace(in.Profile.ID)
		}
		var (
			priorEnv    *LandscapeEnvironment
			fallbackSys string
			allowedNS   []string
		)
		if profID != "" {
			p, exists := cfg.Profiles[profID]
			if !exists {
				return nil, errors.New(msgSettingsProfileNotFound)
			}
			fallbackSys, allowedNS = p.System, p.AllowedNamespaces
			if pe, hasEnv := p.Environment(normEnv); hasEnv {
				if pe.CredentialKey == "" && pe.UserFile == "" && pe.PasswordFile == "" && p.CredentialKey != "" && normEnv == p.PrimaryEnv() {
					pe.CredentialKey = p.CredentialKey
				}
				priorEnv = &pe
			}
		}
		var envTarget LandscapeEnvironment
		if in.Environment != nil {
			built, creds, err := buildEnvironmentDraft(normEnv, *in.Environment, priorEnv, fallbackSys)
			if err != nil {
				return nil, err
			}
			built.Credentials = creds
			envTarget = built
		} else if priorEnv == nil {
			return nil, policy.NewLandscapeEnvNotConfiguredError(profID, normEnv)
		} else {
			envTarget = *priorEnv
		}
		return map[string]any{"connected": true, "env": string(normEnv)}, e.testEnvConnection(ctx, envTarget, allowedNS, e.settingsMgr.TimeoutMs(cfg))
	}
	var (
		draft profileDraftInput
		prior *ProfileRecord
	)
	if in.Profile != nil {
		draft = *in.Profile
	}
	if draftID := strings.TrimSpace(draft.ID); draftID != "" {
		p, ok := cfg.Profiles[draftID]
		if !ok {
			return nil, errors.New(msgSettingsProfileNotFound)
		}
		prior = &p
	}
	target, creds, err := buildProfileDraft(draft, prior)
	if err != nil {
		return nil, err
	}
	target.Credentials = creds
	spec, err := e.settingsMgr.clientSpecForProfile(ctx, target, e.settingsMgr.TimeoutMs(cfg))
	if err != nil {
		return nil, err
	}
	return map[string]any{"connected": true}, e.sapBridge.TestConnection(ctx, spec)
}

func (e *Engine) rpcSettingsSaveProfile(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in, err := decodeRPCChecked[struct {
		Revision *int            `json:"revision"`
		Verify   bool            `json:"verify"`
		Profile  json.RawMessage `json:"profile"`
	}](raw, "Некорректные параметры сохранения профиля.")
	if err != nil {
		return nil, err
	}
	return e.withSettingsLock(ctx, in.Revision, true, func(cfg *LoadedSettings, catalog ProjectsCatalog) (any, error) {
		if cfg.Registry.Profiles == nil && cfg.LegacyError != "" {
			return nil, fmt.Errorf("%s Исправьте старый JSON в настройках плагина.", cfg.LegacyError)
		}
		var draftIn profileDraftInput
		if len(in.Profile) > 0 {
			if json.Unmarshal(in.Profile, &draftIn) != nil {
				return nil, errors.New("Некорректные параметры профиля SAP.")
			}
			_ = json.Unmarshal(in.Profile, &draftIn.present)
		}
		var prior *ProfileRecord
		if draftIn.ID != "" {
			p, ok := cfg.Profiles[draftIn.ID]
			if !ok {
				return nil, errors.New(msgSettingsProfileNotFound)
			}
			prior = &p
		}
		next, creds, err := buildProfileDraft(draftIn, prior)
		if err != nil {
			return nil, err
		}
		var gitChoice *GitChoice
		if prior != nil && (!draftIn.has("git") || (prior.Git != nil && draftIn.Git != nil && *prior.Git == *draftIn.Git)) {
			gitChoice = prior.Git
		} else if draftIn.Git != nil {
			if gitChoice, err = validateGitChoice(ctx, draftIn.Git, catalog); err != nil {
				return nil, err
			}
		}
		if creds != nil {
			if err := e.requireSettingsProtection(ctx); err != nil {
				return nil, err
			}
		}
		primaryEnv, nextEnvs := inferSingleProfileEnv(next), map[string]LandscapeEnvironment{}
		if prior != nil {
			if pp := prior.PrimaryEnv(); policy.IsValidEnvironment(string(pp)) {
				primaryEnv = pp
			}
			maps.Copy(nextEnvs, prior.Environments)
		}
		type stagedEnvCred struct {
			env   policy.Environment
			creds CredentialPair
		}
		var (
			envCredsToStage  []stagedEnvCred
			envVerifyTargets []LandscapeEnvironment
			replacedEnvKeys  []string
		)
		if draftIn.has("environments") {
			for rawEnvKey, rawEnvVal := range draftIn.Environments {
				normEnv, ok := policy.NormalizeEnvironment(rawEnvKey)
				if !ok {
					return nil, fmt.Errorf("Неизвестный контур %q. Допустимы: DEV, DEV_DATA, SAND, TEST, PRD.", rawEnvKey)
				}
				if trimmed := strings.TrimSpace(string(rawEnvVal)); trimmed == "" || trimmed == "null" {
					if normEnv == primaryEnv {
						return nil, errors.New("Нельзя удалить основной контур профиля.")
					}
					if oldEnv, existed := nextEnvs[string(normEnv)]; existed {
						if oldEnv.CredentialKey != "" {
							replacedEnvKeys = append(replacedEnvKeys, oldEnv.CredentialKey)
						}
						delete(nextEnvs, string(normEnv))
					}
					continue
				}
				var envIn envDraftInput
				if json.Unmarshal(rawEnvVal, &envIn) != nil {
					return nil, fmt.Errorf("Некорректные параметры контура %s.", normEnv)
				}
				var priorEnvPtr *LandscapeEnvironment
				if oldEnv, existed := nextEnvs[string(normEnv)]; existed {
					priorEnvPtr = &oldEnv
				}
				if normEnv == primaryEnv {
					envIn.System, envIn.Client, envIn.BaseURL = firstNonEmptyStr(envIn.System, next.System), firstNonEmptyStr(envIn.Client, next.Client), firstNonEmptyStr(envIn.BaseURL, next.BaseURL)
					if envIn.Credentials == nil {
						envIn.Credentials = creds
					}
				}
				builtEnv, envCreds, err := buildEnvironmentDraft(normEnv, envIn, priorEnvPtr, next.System)
				if err != nil {
					return nil, err
				}
				if normEnv == primaryEnv {
					if envCreds != nil && creds == nil {
						creds = envCreds
					}
					if builtEnv.Capabilities != nil {
						nextEnvs[string(normEnv)] = builtEnv
					}
					continue
				}
				if envCreds != nil {
					if err := e.requireSettingsProtection(ctx); err != nil {
						return nil, err
					}
					envCredsToStage, builtEnv.Credentials = append(envCredsToStage, stagedEnvCred{normEnv, *envCreds}), envCreds
				}
				if priorEnvPtr != nil && priorEnvPtr.CredentialKey != "" && (envCreds != nil || builtEnv.CredentialKey != priorEnvPtr.CredentialKey) {
					replacedEnvKeys = append(replacedEnvKeys, priorEnvPtr.CredentialKey)
				}
				priorVer := ""
				if priorEnvPtr != nil {
					priorVer = priorEnvPtr.Verification
				}
				if in.Verify && builtEnv.Enabled {
					envVerifyTargets, builtEnv.Verification = append(envVerifyTargets, builtEnv), "verified"
				} else {
					builtEnv.Verification = resolveVerification(false, sameEnvCredsAndRoute(builtEnv, envCreds, priorEnvPtr), priorVer)
				}
				nextEnvs[string(normEnv)] = builtEnv
			}
		}
		if !in.Verify {
			for _, ns := range next.AllowedNamespaces {
				if prior == nil || !slices.Contains(prior.AllowedNamespaces, ns) {
					return nil, errors.New("Подтвердите подключение для разрешения записи в пространства имён.")
				}
			}
		} else {
			testTarget := next
			testTarget.Credentials = creds
			spec, err := e.settingsMgr.clientSpecForProfile(ctx, testTarget, e.settingsMgr.TimeoutMs(cfg))
			if err != nil {
				return nil, err
			}
			if err := e.sapBridge.TestConnection(ctx, spec); err != nil {
				return nil, err
			}
			for _, extraEnv := range envVerifyTargets {
				if err := e.testEnvConnection(ctx, extraEnv, next.AllowedNamespaces, e.settingsMgr.TimeoutMs(cfg)); err != nil {
					return nil, err
				}
			}
		}
		sameCreds := prior != nil && creds == nil && next.CredentialKey == prior.CredentialKey && next.UserFile == prior.UserFile && next.PasswordFile == prior.PasswordFile
		priorVer := ""
		if prior != nil {
			priorVer = prior.Verification
		}
		reg, stagedKeys, newKey := cfg.Registry, map[string]struct{}{}, ""
		if creds != nil {
			if newKey, err = e.stageSecretKey(ctx, &reg, stagedKeys, *creds); err != nil {
				return nil, err
			}
			next.CredentialKey = newKey
		}
		next.Git, next.Verification = gitChoice, resolveVerification(in.Verify, sameCreds, priorVer)
		for _, sc := range envCredsToStage {
			envKey, err := e.stageSecretKey(ctx, &reg, stagedKeys, sc.creds)
			if err != nil {
				return nil, err
			}
			entry := nextEnvs[string(sc.env)]
			entry.CredentialKey, entry.Credentials = envKey, nil
			nextEnvs[string(sc.env)] = entry
		}
		if !policy.IsValidEnvironment(string(primaryEnv)) {
			if resolved := resolvePrimaryEnvKey(ProfileRecord{DefaultEnv: next.DefaultEnv, Environments: nextEnvs}); policy.IsValidEnvironment(string(resolved)) {
				primaryEnv = resolved
			}
		}
		if policy.IsValidEnvironment(string(primaryEnv)) {
			pe := nextEnvs[string(primaryEnv)]
			pe.Env, pe.System, pe.Client, pe.BaseURL, pe.Enabled = string(primaryEnv), next.System, next.Client, next.BaseURL, true
			pe.CredentialKey, pe.UserFile, pe.PasswordFile, pe.Verification, pe.Credentials = next.CredentialKey, next.UserFile, next.PasswordFile, next.Verification, nil
			if primaryEnv == policy.EnvPRD && pe.Capabilities == nil {
				caps := policy.DefaultPRDCapabilities()
				pe.Capabilities = &caps
			}
			nextEnvs[string(primaryEnv)], next.DefaultEnv = pe, string(primaryEnv)
		} else {
			next.DefaultEnv = string(policy.EnvUnknown)
		}
		next.Environments = nextEnvs
		next = normalizeLandscapeProfile(next)
		if prior != nil && prior.CredentialKey != "" && (newKey != "" || next.CredentialKey != prior.CredentialKey) {
			replacedEnvKeys = append(replacedEnvKeys, prior.CredentialKey)
		}
		reg.Profiles, reg.SecretCleanup = upsertProfileInList(cfg.ProfileList, next), filterSecretCleanup(reg.SecretCleanup, stagedKeys, replacedEnvKeys...)
		snap, err := e.commitSettingsChange(ctx, cfg, catalog, reg)
		e.settingsMgr.drainSecretCleanup(ctx)
		if err != nil {
			return nil, err
		}
		e.invalidateProfileAndRoutes(next)
		if prior != nil {
			for _, r := range prior.AllRoutes() {
				e.sapBridge.InvalidateRouteCaches(r.BaseURL, r.System, r.Client)
			}
		}
		return snap, nil
	})
}

func (e *Engine) rpcSettingsSaveEnvironment(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in, err := decodeRPCChecked[struct {
		Revision    *int          `json:"revision"`
		ProfileID   string        `json:"profileId"`
		Env         string        `json:"env"`
		TargetEnv   string        `json:"targetEnv"`
		Verify      bool          `json:"verify"`
		Environment envDraftInput `json:"environment"`
	}](raw, "Некорректные параметры сохранения контура SAP.")
	if err != nil {
		return nil, err
	}
	normEnv, ok := policy.NormalizeEnvironment(firstNonEmptyStr(in.Env, in.TargetEnv, in.Environment.Env))
	if !ok {
		return nil, errors.New("Укажите корректный контур SAP: DEV, DEV_DATA, SAND, TEST или PRD.")
	}
	return e.withSettingsLock(ctx, in.Revision, true, func(cfg *LoadedSettings, catalog ProjectsCatalog) (any, error) {
		prior, exists := cfg.Profiles[strings.TrimSpace(in.ProfileID)]
		if !exists {
			return nil, errors.New(msgSettingsProfileNotFound)
		}
		prior = normalizeLandscapeProfile(prior)
		var priorEnvPtr *LandscapeEnvironment
		if existingEnv, hasEnv := prior.Environments[string(normEnv)]; hasEnv {
			priorEnvPtr = &existingEnv
		}
		nextEnv, creds, err := buildEnvironmentDraft(normEnv, in.Environment, priorEnvPtr, prior.System)
		if err != nil {
			return nil, err
		}
		if normEnv == prior.PrimaryEnv() && priorEnvPtr != nil && !sameRoute(
			canonical.Route{BaseURL: nextEnv.BaseURL, System: nextEnv.System, Client: nextEnv.Client},
			canonical.Route{BaseURL: priorEnvPtr.BaseURL, System: priorEnvPtr.System, Client: priorEnvPtr.Client},
		) {
			return nil, errors.New("Шлюз, система и клиент основного контура закреплены за профилем. Для другой цели создайте профиль.")
		}
		if creds != nil {
			if err := e.requireSettingsProtection(ctx); err != nil {
				return nil, err
			}
		}
		if in.Verify {
			testEnv := nextEnv
			testEnv.Credentials = creds
			if err := e.testEnvConnection(ctx, testEnv, prior.AllowedNamespaces, e.settingsMgr.TimeoutMs(cfg)); err != nil {
				return nil, err
			}
		}
		reg, stagedKeys, newKey, priorVer := cfg.Registry, map[string]struct{}{}, "", ""
		if creds != nil {
			if newKey, err = e.stageSecretKey(ctx, &reg, stagedKeys, *creds); err != nil {
				return nil, err
			}
			nextEnv.CredentialKey = newKey
		}
		if priorEnvPtr != nil {
			priorVer = priorEnvPtr.Verification
		}
		nextEnv.Verification = resolveVerification(in.Verify, sameEnvCredsAndRoute(nextEnv, creds, priorEnvPtr), priorVer)
		updatedProfile := prior
		updatedProfile.Environments = maps.Clone(prior.Environments)
		if updatedProfile.Environments == nil {
			updatedProfile.Environments = map[string]LandscapeEnvironment{}
		}
		updatedProfile.Environments[string(normEnv)] = nextEnv
		if !policy.IsValidEnvironment(updatedProfile.DefaultEnv) {
			updatedProfile.DefaultEnv = string(normEnv)
		}
		updatedProfile = normalizeLandscapeProfile(updatedProfile)
		var extraCleanup []string
		if priorEnvPtr != nil && priorEnvPtr.CredentialKey != "" && (newKey != "" || nextEnv.CredentialKey != priorEnvPtr.CredentialKey) {
			extraCleanup = append(extraCleanup, priorEnvPtr.CredentialKey)
		}
		reg.Profiles, reg.SecretCleanup = upsertProfileInList(cfg.ProfileList, updatedProfile), filterSecretCleanup(reg.SecretCleanup, stagedKeys, extraCleanup...)
		snap, err := e.commitSettingsChange(ctx, cfg, catalog, reg)
		e.settingsMgr.drainSecretCleanup(ctx)
		if err != nil {
			return nil, err
		}
		e.sapBridge.InvalidateProfileEnv(updatedProfile.ID, string(normEnv))
		e.sapBridge.InvalidateRouteCaches(nextEnv.BaseURL, nextEnv.System, nextEnv.Client)
		if priorEnvPtr != nil {
			e.sapBridge.InvalidateRouteCaches(priorEnvPtr.BaseURL, priorEnvPtr.System, priorEnvPtr.Client)
		}
		return snap, nil
	})
}

func (e *Engine) rpcSettingsDeleteEnvironment(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in, err := decodeRPCChecked[struct {
		Revision  *int   `json:"revision"`
		ProfileID string `json:"profileId"`
		Env       string `json:"env"`
		TargetEnv string `json:"targetEnv"`
		Confirmed *bool  `json:"confirmed"`
	}](raw, "Некорректные параметры удаления контура SAP.")
	if err != nil {
		return nil, err
	}
	if in.Confirmed != nil && !*in.Confirmed {
		return nil, errors.New("Подтвердите удаление контура SAP.")
	}
	normEnv, ok := policy.NormalizeEnvironment(firstNonEmptyStr(in.Env, in.TargetEnv))
	if !ok {
		return nil, errors.New("Укажите корректный контур SAP: DEV, DEV_DATA, SAND, TEST или PRD.")
	}
	return e.withSettingsLock(ctx, in.Revision, true, func(cfg *LoadedSettings, catalog ProjectsCatalog) (any, error) {
		prior, exists := cfg.Profiles[strings.TrimSpace(in.ProfileID)]
		if !exists {
			return nil, errors.New(msgSettingsProfileNotFound)
		}
		prior = normalizeLandscapeProfile(prior)
		removedEnv, hasEnv := prior.Environments[string(normEnv)]
		if !hasEnv {
			return nil, policy.NewLandscapeEnvNotConfiguredError(prior.ID, normEnv)
		}
		if len(prior.Environments) <= 1 || normEnv == prior.PrimaryEnv() {
			return nil, errors.New("Нельзя удалить основной контур профиля. Удалите профиль целиком.")
		}
		updatedProfile := prior
		updatedProfile.Environments = maps.Clone(prior.Environments)
		delete(updatedProfile.Environments, string(normEnv))
		reg := cfg.Registry
		reg.Profiles = upsertProfileInList(cfg.ProfileList, normalizeLandscapeProfile(updatedProfile))
		if removedEnv.CredentialKey != "" {
			reg.SecretCleanup = append(reg.SecretCleanup, removedEnv.CredentialKey)
		}
		snap, err := e.commitSettingsChange(ctx, cfg, catalog, reg)
		if err != nil {
			return nil, err
		}
		e.sapBridge.InvalidateProfileEnv(prior.ID, string(normEnv))
		e.sapBridge.InvalidateRouteCaches(removedEnv.BaseURL, removedEnv.System, removedEnv.Client)
		e.settingsMgr.drainSecretCleanup(ctx)
		return snap, nil
	})
}

func (e *Engine) rpcSettingsDuplicateProfile(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		Revision *int   `json:"revision"`
		ID       string `json:"id"`
	}](raw)
	return e.withSettingsLock(ctx, in.Revision, true, func(cfg *LoadedSettings, catalog ProjectsCatalog) (any, error) {
		prior, ok := cfg.Profiles[in.ID]
		if !ok {
			return nil, errors.New(msgSettingsProfileNotFound)
		}
		prior = normalizeLandscapeProfile(prior)
		copyRec := prior
		copyRec.ID, copyRec.Label, copyRec.Environments = uuid.NewString(), prior.Label+" (копия)", make(map[string]LandscapeEnvironment, len(prior.Environments))
		reg, newKeys := cfg.Registry, map[string]struct{}{}
		for _, env := range policy.AllEnvironments {
			envRec, ok := prior.Environments[string(env)]
			if !ok {
				continue
			}
			clonedEnv := envRec
			clonedEnv.Capabilities = clonePtr(envRec.Capabilities)
			if envRec.CredentialKey != "" {
				resolvedEnv, err := e.settingsMgr.CredentialsForEnvironment(ctx, envRec, false)
				if err != nil {
					return nil, err
				}
				if resolvedEnv.Credentials != nil {
					envKey, err := e.stageSecretKey(ctx, &reg, newKeys, *resolvedEnv.Credentials)
					if err != nil {
						return nil, err
					}
					clonedEnv.CredentialKey, clonedEnv.Credentials = envKey, nil
				}
			}
			copyRec.Environments[string(env)] = clonedEnv
		}
		reg.Profiles, reg.SecretCleanup = append(append([]ProfileRecord(nil), cfg.ProfileList...), normalizeLandscapeProfile(copyRec)), filterSecretCleanup(reg.SecretCleanup, newKeys)
		snap, err := e.commitSettingsChange(ctx, cfg, catalog, reg)
		if len(newKeys) > 0 {
			e.settingsMgr.drainSecretCleanup(ctx)
		}
		return snap, err
	})
}

type boundThreadRef struct {
	key string
	rec ThreadBindingRecord
}

type boundWorkspaceRef struct {
	key  string
	wsID string
	name string
	rec  WorkspaceBinding
}

func formatThreadsPrepositional(n int) string {
	if n%10 == 1 && n%100 != 11 {
		return fmt.Sprintf("%d треде", n)
	}
	return fmt.Sprintf("%d тредах", n)
}

func formatProfileInUseMessage(threads []boundThreadRef, workspaces []boundWorkspaceRef) string {
	if len(threads) == 1 && len(workspaces) == 0 && strings.TrimSpace(threads[0].rec.ThreadID) != "" {
		return fmt.Sprintf("Профиль используется в треде «%s». Отвяжите его в настройках треда или выполните принудительное удаление.", threads[0].rec.ThreadID)
	}
	if len(workspaces) == 1 && len(threads) == 0 && strings.TrimSpace(workspaces[0].name) != "" {
		return fmt.Sprintf("Профиль используется в «%s». Отвяжите его в настройках этого worktree или выполните принудительное удаление.", workspaces[0].name)
	}
	parts := make([]string, 0, 2)
	if len(threads) > 0 {
		parts = append(parts, formatThreadsPrepositional(len(threads)))
	}
	if len(workspaces) > 0 {
		parts = append(parts, fmt.Sprintf("%d worktree", len(workspaces)))
	}
	return fmt.Sprintf("Профиль используется в %s. Отвяжите его или выполните принудительное удаление.", strings.Join(parts, " и "))
}

func pickNextDefaultProfileID(remaining []ProfileRecord) string {
	for _, p := range remaining {
		if profileReadyForAutoAttach(normalizeLandscapeProfile(p)) {
			return p.ID
		}
	}
	if len(remaining) > 0 {
		return remaining[0].ID
	}
	return ""
}

func (e *Engine) reassignDefaultProfile(ctx context.Context, deletedID string, remaining []ProfileRecord) {
	if e.settingsStore == nil {
		return
	}
	all, err := e.settingsStore.GetAll(ctx)
	if err != nil {
		return
	}
	nextDefault := pickNextDefaultProfileID(remaining)
	updated := false
	for _, key := range []string{"defaultProfileId", "defaultProfile"} {
		if decodeSettingString(all, key, "") == deletedID {
			if serr := e.settingsStore.Set(ctx, key, nextDefault); serr == nil {
				updated = true
			}
		}
	}
	if updated {
		e.emitSettingsChanged(ctx, "defaultProfileId")
	}
}

func (e *Engine) rpcSettingsDeleteProfile(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		Revision  *int   `json:"revision"`
		ID        string `json:"id"`
		Confirmed bool   `json:"confirmed"`
		Force     bool   `json:"force,omitempty"`
	}](raw)
	if !in.Confirmed {
		return nil, errors.New("Подтвердите удаление профиля SAP.")
	}
	return e.withSettingsLock(ctx, in.Revision, true, func(cfg *LoadedSettings, catalog ProjectsCatalog) (any, error) {
		prior, ok := cfg.Profiles[in.ID]
		if !ok {
			return nil, errors.New(msgSettingsProfileNotFound)
		}
		const checkErr = "Не удалось проверить привязки профиля. Повторите удаление позже."
		var boundThreads []boundThreadRef
		var boundWorkspaces []boundWorkspaceRef
		seenWSKeys := map[string]struct{}{}
		if e.workspace != nil {
			wsRes, err := e.workspace.ListWorkspaces(ctx)
			if err != nil || wsRes.Truncated {
				return nil, errors.New(checkErr)
			}
			for _, ws := range wsRes.Workspaces {
				if !isLocalWorkspace(ws) {
					continue
				}
				wsKey := WorkspaceStorageKey(ws.ID)
				seenWSKeys[wsKey] = struct{}{}
				if saved, err := e.loadBinding(ctx, ws.ID); err == nil && saved != nil && !saved.Detached && saved.Profile.ID == in.ID {
					boundWorkspaces = append(boundWorkspaces, boundWorkspaceRef{key: wsKey, wsID: ws.ID, name: ws.Name, rec: *saved})
				}
			}
		}
		if e.kv != nil {
			keys, kerr := e.kv.Keys(ctx)
			if kerr != nil {
				return nil, errors.New(checkErr)
			}
			for _, k := range keys {
				switch {
				case strings.HasPrefix(k, "thread-binding-v1-"):
					rawRec, found, rerr := e.kv.Get(ctx, k)
					if rerr != nil {
						return nil, errors.New(checkErr)
					}
					var rec ThreadBindingRecord
					if found && len(rawRec) > 0 && json.Unmarshal(rawRec, &rec) == nil && !rec.Detached && rec.ProfileID == in.ID {
						boundThreads = append(boundThreads, boundThreadRef{key: k, rec: rec})
					}
				case strings.HasPrefix(k, "workspace-"):
					if _, seen := seenWSKeys[k]; seen {
						continue
					}
					rawRec, found, rerr := e.kv.Get(ctx, k)
					if rerr != nil {
						return nil, errors.New(checkErr)
					}
					var wb WorkspaceBinding
					if found && len(rawRec) > 0 && json.Unmarshal(rawRec, &wb) == nil && !wb.Detached && wb.Profile.ID == in.ID {
						boundWorkspaces = append(boundWorkspaces, boundWorkspaceRef{key: k, rec: wb})
					}
				}
			}
		}
		if !in.Force && (len(boundThreads) > 0 || len(boundWorkspaces) > 0) {
			return nil, bindingError(
				errCodeProfileInUse,
				formatProfileInUseMessage(boundThreads, boundWorkspaces),
				map[string]any{
					"profileId":       in.ID,
					"boundThreads":    len(boundThreads),
					"boundWorkspaces": len(boundWorkspaces),
				},
			)
		}
		if in.Force && e.kv != nil {
			now := e.bindingNow().UTC().Format(time.RFC3339Nano)
			for _, bt := range boundThreads {
				rec := bt.rec
				rec.SchemaVersion = threadBindingSchemaVersion
				rec.Version++
				rec.Source = bindingSourceManual
				rec.ProfileID = ""
				rec.ActiveEnv = ""
				rec.RouteFingerprint = ""
				rec.Detached = true
				rec.Diagnostic = ""
				rec.Undo = nil
				rec.UpdatedAt = now
				encoded, merr := json.Marshal(rec)
				if merr != nil {
					return nil, merr
				}
				if serr := e.kv.Set(ctx, bt.key, encoded); serr != nil {
					return nil, serr
				}
				if rec.OriginWorkspaceID != "" {
					e.resetThreadCaches(rec.OriginWorkspaceID, "")
				}
				if rec.ThreadID != "" {
					e.emitBindingChanged(rec.ThreadID, "", bindingSourceManual)
				}
			}
			for _, bw := range boundWorkspaces {
				wb := bw.rec
				wb.Detached = true
				if wb.Transports == nil {
					wb.Transports = []string{}
				}
				encoded, merr := json.Marshal(wb)
				if merr != nil {
					return nil, merr
				}
				if serr := e.kv.Set(ctx, bw.key, encoded); serr != nil {
					return nil, serr
				}
				if bw.wsID != "" {
					e.handleWorkspaceRemoved(ctx, bw.wsID)
					e.emitContextChanged(bw.wsID)
				}
			}
		}
		reg := cfg.Registry
		reg.Profiles = slices.DeleteFunc(append([]ProfileRecord(nil), cfg.ProfileList...), func(p ProfileRecord) bool { return p.ID == in.ID })
		reg.SecretCleanup = append(reg.SecretCleanup, prior.AllCredentialKeys()...)
		snap, err := e.commitSettingsChange(ctx, cfg, catalog, reg)
		if err != nil {
			return nil, err
		}
		e.reassignDefaultProfile(ctx, in.ID, reg.Profiles)
		e.invalidateProfileAndRoutes(prior)
		e.settingsMgr.drainSecretCleanup(ctx)
		return snap, nil
	})
}

func (e *Engine) rpcSettingsImport(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct{ Revision *int }](raw)
	return e.withSettingsLock(ctx, in.Revision, false, func(cfg *LoadedSettings, catalog ProjectsCatalog) (any, error) {
		if cfg.LegacyError != "" {
			return nil, errors.New(cfg.LegacyError)
		}
		if len(cfg.Legacy) == 0 {
			return e.settingsMgr.Snapshot(ctx, cfg, catalog), nil
		}
		profiles, added := append([]ProfileRecord(nil), cfg.ProfileList...), cfg.Registry.Profiles == nil
		for _, entry := range cfg.Legacy {
			if prior, ok := cfg.Profiles[entry.ID]; ok {
				if !sameProfileRoute(prior, entry) {
					return nil, fmt.Errorf("У профиля «%s» в JSON другой шлюз, система или клиент. Укажите новый ID.", entry.ID)
				}
				continue
			}
			profiles, added = append(profiles, entry), true
		}
		if !added {
			return e.settingsMgr.Snapshot(ctx, cfg, catalog), nil
		}
		reg := cfg.Registry
		reg.Profiles = profiles
		return e.commitSettingsChange(ctx, cfg, catalog, reg)
	})
}

func (e *Engine) rpcSettingsSetDefault(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		Revision *int       `json:"revision"`
		Git      *GitChoice `json:"git"`
	}](raw)
	return e.withSettingsLock(ctx, in.Revision, false, func(cfg *LoadedSettings, catalog ProjectsCatalog) (any, error) {
		validated, err := validateGitChoice(ctx, in.Git, catalog)
		if err != nil {
			return nil, err
		}
		reg := cfg.Registry
		reg.DefaultGit = validated
		return e.commitSettingsChange(ctx, cfg, catalog, reg)
	})
}

func (e *Engine) rpcSettingsSetAdapter(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		Revision       *int `json:"revision"`
		TimeoutSeconds *int `json:"timeoutSeconds"`
	}](raw)
	if in.TimeoutSeconds == nil || *in.TimeoutSeconds < 1 || *in.TimeoutSeconds > 300 {
		return nil, errors.New("Укажите таймаут от 1 до 300 секунд.")
	}
	return e.withSettingsLock(ctx, in.Revision, false, func(cfg *LoadedSettings, catalog ProjectsCatalog) (any, error) {
		reg, t := cfg.Registry, *in.TimeoutSeconds
		reg.TimeoutSeconds = &t
		snap, err := e.commitSettingsChange(ctx, cfg, catalog, reg)
		if err != nil {
			return nil, err
		}
		for _, p := range cfg.ProfileList {
			e.sapBridge.InvalidateProfile(p.ID)
			for _, r := range p.AllRoutes() {
				e.sapBridge.InvalidateRoute(r.BaseURL, r.System, r.Client)
			}
		}
		return snap, nil
	})
}

func (e *Engine) rpcSettingsSetBugReporting(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in, err := decodeRPCChecked[struct {
		Revision      *int           `json:"revision"`
		Mode          bugreport.Mode `json:"mode"`
		GitlabHost    string         `json:"gitlabHost"`
		GitlabProject string         `json:"gitlabProject"`
		EndpointURL   string         `json:"endpointUrl"`
	}](raw, "Некорректные параметры настроек баг-репортов.")
	if err != nil {
		return nil, err
	}
	nextCfg, err := bugreport.ValidateConfig(bugreport.Config{Mode: in.Mode, GitlabHost: in.GitlabHost, GitlabProject: in.GitlabProject, EndpointURL: in.EndpointURL})
	if err != nil {
		return nil, err
	}
	return e.withSettingsLock(ctx, in.Revision, false, func(cfg *LoadedSettings, catalog ProjectsCatalog) (any, error) {
		reg := cfg.Registry
		reg.BugReporting = &nextCfg
		snap, err := e.commitSettingsChange(ctx, cfg, catalog, reg)
		if err != nil {
			return nil, err
		}
		if e.bugReports != nil {
			e.bugReports.UpdateConfig(nextCfg)
		}
		e.emitSettingsChanged(ctx, "bugReporting")
		return snap, nil
	})
}

func (e *Engine) rpcSettingsSetPrWritingStyle(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in, err := decodeRPCChecked[struct {
		Revision           *int               `json:"revision"`
		Mode               PrWritingStyleMode `json:"mode"`
		CustomInstructions *string            `json:"customInstructions"`
	}](raw, "validation error: invalid prWritingStyle settings payload")
	if err != nil {
		return nil, err
	}
	if _, err := normalizePrWritingStyleMode(in.Mode); err != nil {
		return nil, err
	}
	return e.withSettingsLock(ctx, in.Revision, false, func(cfg *LoadedSettings, catalog ProjectsCatalog) (any, error) {
		rawInstructions := cfg.PrWritingStyle.CustomInstructions
		if in.CustomInstructions != nil {
			rawInstructions = *in.CustomInstructions
		}
		nextCfg, err := NormalizePrWritingStyle(PrWritingStyleConfig{Mode: in.Mode, CustomInstructions: rawInstructions})
		if err != nil {
			return nil, err
		}
		reg := cfg.Registry
		reg.PrWritingStyle = &nextCfg
		snap, err := e.commitSettingsChange(ctx, cfg, catalog, reg)
		if err != nil {
			return nil, err
		}
		e.emitSettingsChanged(ctx, "prWritingStyle")
		return snap, nil
	})
}
