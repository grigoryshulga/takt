package engine

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"sap-ade-sidecar/internal/bugreport"
	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/gitworktree"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sap"
	"sap-ade-sidecar/internal/store"
	"sap-ade-sidecar/internal/telemetry"
)

const (
	settingsRegistryKey      = "sap-settings"
	settingsSchemaVersion    = 2
	defaultTimeoutSeconds    = 120
	settingsSnapshotCacheTTL = 3 * time.Second
)

var (
	profileIDRe     = regexp.MustCompile(`^[\w-]+$`)
	profileSystemRe = regexp.MustCompile(`^[\w-]+$`)
	profileClientRe = regexp.MustCompile(`^\d{3}$`)
)

type FlexibleTimestamp string

func (t FlexibleTimestamp) String() string { return string(t) }
func (t *FlexibleTimestamp) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		*t = ""
		return nil
	}
	if trimmed[0] == '"' {
		var s string
		if err := json.Unmarshal(trimmed, &s); err != nil {
			return err
		}
		*t = FlexibleTimestamp(s)
		return nil
	}
	if (trimmed[0] >= '0' && trimmed[0] <= '9') || trimmed[0] == '-' {
		var num json.Number
		dec := json.NewDecoder(bytes.NewReader(trimmed))
		dec.UseNumber()
		if err := dec.Decode(&num); err != nil {
			return fmt.Errorf("invalid timestamp number: %w", err)
		}
		ms, err := num.Int64()
		if err != nil {
			f, ferr := num.Float64()
			if ferr != nil || math.IsNaN(f) || math.IsInf(f, 0) {
				return fmt.Errorf("invalid timestamp number %q", num.String())
			}
			if math.Trunc(f) != f {
				return fmt.Errorf("invalid non-integer timestamp number %q", num.String())
			}
			if f < float64(math.MinInt64) || f >= 9223372036854775808.0 {
				return fmt.Errorf("timestamp number %q out of range", num.String())
			}
			ms = int64(f)
		}
		if ms == 0 {
			*t = ""
		} else {
			*t = FlexibleTimestamp(time.UnixMilli(ms).UTC().Format(time.RFC3339))
		}
		return nil
	}
	return fmt.Errorf("invalid timestamp value %s: expected string, number, or null", string(trimmed))
}

type GitChoice struct {
	ProjectID  string `json:"projectId"`
	BaseBranch string `json:"baseBranch"`
}
type CredentialPair struct {
	User     string `json:"user"`
	Password string `json:"password"`
}
type ProfileRecord struct {
	ID                  string                          `json:"id"`
	Label               string                          `json:"label"`
	System              string                          `json:"system"`
	Client              string                          `json:"client"`
	BaseURL             string                          `json:"baseUrl"`
	CredentialKey       string                          `json:"credentialKey,omitempty"`
	UserFile            string                          `json:"userFile,omitempty"`
	PasswordFile        string                          `json:"passwordFile,omitempty"`
	AllowedNamespaces   []string                        `json:"allowedNamespaces,omitempty"`
	Verification        string                          `json:"verification,omitempty"`
	Git                 *GitChoice                      `json:"git"`
	Tier                string                          `json:"tier,omitempty"`
	ReadOnly            bool                            `json:"readOnly,omitempty"`
	AllowWrites         *bool                           `json:"allowWrites,omitempty"`
	ATCGateMode         string                          `json:"atcGateMode,omitempty"`
	ATCGateThreshold    string                          `json:"atcGateThreshold,omitempty"`
	ATCGateAction       string                          `json:"atcGateAction,omitempty"`
	DefaultCheckVariant string                          `json:"defaultCheckVariant,omitempty"`
	DefaultEnv          string                          `json:"defaultEnv,omitempty"`
	Environments        map[string]LandscapeEnvironment `json:"environments,omitempty"`
	UpdatedAt           FlexibleTimestamp               `json:"updatedAt,omitempty"`
	Credentials         *CredentialPair                 `json:"-"`
}
type PublicProfile struct {
	ID                  string                                `json:"id"`
	Label               string                                `json:"label"`
	System              string                                `json:"system"`
	Client              string                                `json:"client"`
	BaseURL             string                                `json:"baseUrl"`
	UserFile            string                                `json:"userFile,omitempty"`
	PasswordFile        string                                `json:"passwordFile,omitempty"`
	AllowedNamespaces   []string                              `json:"allowedNamespaces,omitempty"`
	Verification        string                                `json:"verification,omitempty"`
	Git                 *GitChoice                            `json:"git"`
	ATCGateMode         string                                `json:"atcGateMode,omitempty"`
	ATCGateThreshold    string                                `json:"atcGateThreshold,omitempty"`
	ATCGateAction       string                                `json:"atcGateAction,omitempty"`
	DefaultCheckVariant string                                `json:"defaultCheckVariant,omitempty"`
	CredentialMode      string                                `json:"credentialMode"`
	DefaultEnv          string                                `json:"defaultEnv"`
	AvailableEnvs       []string                              `json:"availableEnvs"`
	Environments        map[string]PublicLandscapeEnvironment `json:"environments"`
}
type SettingsRegistry struct {
	SchemaVersion  int                   `json:"schemaVersion"`
	Revision       int                   `json:"revision"`
	UpdatedAt      FlexibleTimestamp     `json:"updatedAt,omitempty"`
	Profiles       []ProfileRecord       `json:"profiles"`
	DefaultGit     *GitChoice            `json:"defaultGit"`
	TimeoutSeconds *int                  `json:"timeoutSeconds,omitempty"`
	SecretCleanup  []string              `json:"secretCleanup,omitempty"`
	Telemetry      *telemetry.Config     `json:"telemetry,omitempty"`
	BugReporting   *bugreport.Config     `json:"bugReporting,omitempty"`
	PrWritingStyle *PrWritingStyleConfig `json:"prWritingStyle,omitempty"`
}
type LoadedSettings struct {
	Registry                             SettingsRegistry
	Profiles                             map[string]ProfileRecord
	ProfileList, Legacy                  []ProfileRecord
	LegacyError, Executable, RoleProfile string
	AgentMcp                             bool
	Telemetry                            telemetry.Config
	BugReporting                         bugreport.Config
	PrWritingStyle                       PrWritingStyleConfig
}
type ProjectSummary struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Path string `json:"path"`
}
type ProjectsCatalog struct {
	Projects          []protocol.ProjectRef
	ProjectsTruncated bool
}
type SettingsSnapshot struct {
	Revision          int                  `json:"revision"`
	AgentMcp          bool                 `json:"agentMcp"`
	TimeoutSeconds    int                  `json:"timeoutSeconds"`
	Profiles          []PublicProfile      `json:"profiles"`
	KeyringAvailable  bool                 `json:"keyringAvailable"`
	Projects          []ProjectSummary     `json:"projects"`
	ProjectsTruncated bool                 `json:"projectsTruncated"`
	DefaultGit        *GitChoice           `json:"defaultGit"`
	LegacyCount       int                  `json:"legacyCount"`
	LegacyError       *string              `json:"legacyError"`
	Telemetry         telemetry.Config     `json:"telemetry"`
	BugReporting      bugreport.Config     `json:"bugReporting"`
	PrWritingStyle    PrWritingStyleConfig `json:"prWritingStyle"`
}
type SettingsManager struct {
	mu               sync.Mutex
	hostName         string
	kv               store.KVStore
	settings         settingsPort
	secrets          protocol.SecretStore
	ws               protocol.WorkspaceProvider
	notifier         protocol.Notifier
	sap              *SAPBridge
	snapshotMu       sync.RWMutex
	snapshotGen      uint64
	cachedSnapshot   *SettingsSnapshot
	snapshotExpireAt time.Time
	snapshotTTL      time.Duration
	snapshotClock    func() time.Time
}

func newSettingsManager(hostName string, kv store.KVStore, settings settingsPort, secrets protocol.SecretStore, ws protocol.WorkspaceProvider, notifier protocol.Notifier, sapBridge *SAPBridge) *SettingsManager {
	return &SettingsManager{
		hostName: firstNonEmptyStr(hostName, "SAP ADE"), kv: kv, settings: settings, secrets: secrets,
		ws: ws, notifier: notifier, sap: sapBridge, snapshotTTL: settingsSnapshotCacheTTL, snapshotClock: time.Now,
	}
}
func (m *SettingsManager) snapshotNow() time.Time {
	if m.snapshotClock != nil {
		return m.snapshotClock()
	}
	return time.Now()
}
func (m *SettingsManager) snapshotGeneration() uint64 {
	m.snapshotMu.RLock()
	defer m.snapshotMu.RUnlock()
	return m.snapshotGen
}
func (m *SettingsManager) InvalidateSnapshotCache() {
	m.snapshotMu.Lock()
	m.snapshotGen++
	m.cachedSnapshot, m.snapshotExpireAt = nil, time.Time{}
	m.snapshotMu.Unlock()
}
func (m *SettingsManager) getCachedSnapshot() (SettingsSnapshot, bool) {
	m.snapshotMu.RLock()
	defer m.snapshotMu.RUnlock()
	if m.cachedSnapshot == nil || !m.snapshotNow().Before(m.snapshotExpireAt) {
		return SettingsSnapshot{}, false
	}
	return *m.cachedSnapshot, true
}
func (m *SettingsManager) setCachedSnapshot(gen uint64, snap SettingsSnapshot) {
	if m.snapshotTTL <= 0 {
		return
	}
	cp := snap
	m.snapshotMu.Lock()
	if m.snapshotGen == gen {
		m.cachedSnapshot, m.snapshotExpireAt = &cp, m.snapshotNow().Add(m.snapshotTTL)
	}
	m.snapshotMu.Unlock()
}
func (m *SettingsManager) protection(ctx context.Context) bool {
	if m.secrets == nil {
		return false
	}
	st, err := m.secrets.ProtectionStatus(ctx)
	return err == nil && st.Protected
}
func (m *SettingsManager) readRegistry(ctx context.Context) (SettingsRegistry, error) {
	def := SettingsRegistry{SchemaVersion: settingsSchemaVersion}
	if m.kv == nil {
		return def, nil
	}
	raw, found, err := m.kv.Get(ctx, settingsRegistryKey)
	if err != nil || !found || len(raw) == 0 {
		return def, err
	}
	var reg SettingsRegistry
	if err := json.Unmarshal(raw, &reg); err != nil {
		return def, err
	}
	if reg.SchemaVersion != 0 && reg.SchemaVersion != 1 && reg.SchemaVersion != settingsSchemaVersion {
		return def, errors.New("Версия сохранённых настроек SAP требует обновления плагина.")
	}
	if reg.SchemaVersion == 0 {
		reg.SchemaVersion = settingsSchemaVersion
	}
	for i := range reg.Profiles {
		reg.Profiles[i] = normalizeLandscapeProfile(reg.Profiles[i])
	}
	return reg, nil
}
func (m *SettingsManager) writeRegistry(ctx context.Context, reg SettingsRegistry) error {
	if m.kv == nil {
		return errors.New("storage is not configured")
	}
	reg.SchemaVersion = settingsSchemaVersion
	for i := range reg.Profiles {
		reg.Profiles[i] = normalizeLandscapeProfile(reg.Profiles[i])
	}
	b, err := json.Marshal(reg)
	if err != nil {
		return err
	}
	if err := m.kv.Set(ctx, settingsRegistryKey, b); err != nil {
		return err
	}
	m.InvalidateSnapshotCache()
	if m.sap != nil {
		m.sap.InvalidateTimeoutCache()
	}
	return nil
}
func (m *SettingsManager) drainSecretCleanup(ctx context.Context) {
	if m.secrets == nil || m.kv == nil {
		return
	}
	reg, err := m.readRegistry(ctx)
	if err != nil || len(reg.SecretCleanup) == 0 {
		return
	}
	inUse := map[string]struct{}{}
	for _, p := range reg.Profiles {
		for _, k := range p.AllCredentialKeys() {
			inUse[k] = struct{}{}
		}
	}
	var remaining []string
	changed := false
	for _, key := range reg.SecretCleanup {
		if hasKey(inUse, key) {
			changed = true
		} else if m.secrets.Delete(ctx, key) != nil {
			if m.notifier != nil {
				_ = m.notifier.Log("warn", "Удаление сохранённых реквизитов SAP будет повторено.", nil)
			}
			remaining = append(remaining, key)
		} else {
			changed = true
		}
	}
	if changed {
		reg.SecretCleanup = remaining
		_ = m.writeRegistry(ctx, reg)
	}
}
func (m *SettingsManager) stageSecret(ctx context.Context, reg *SettingsRegistry, key string, creds CredentialPair) error {
	if m.secrets == nil {
		return fmt.Errorf("Защищённое хранилище %s недоступно.", m.hostName)
	}
	reg.SecretCleanup = append(reg.SecretCleanup, key)
	if err := m.writeRegistry(ctx, *reg); err != nil {
		return err
	}
	payload, err := json.Marshal(creds)
	if err != nil {
		return err
	}
	if m.secrets.Set(ctx, key, string(payload)) != nil {
		return fmt.Errorf("Не удалось сохранить логин и пароль в защищённом хранилище %s.", m.hostName)
	}
	return nil
}
func decodeSettingJSON[T any](all map[string]json.RawMessage, key string, regVal *T, def T) T {
	if regVal != nil {
		return *regVal
	}
	if raw := all[key]; len(raw) > 0 {
		var v T
		if json.Unmarshal(raw, &v) == nil {
			return v
		}
	}
	return def
}
func decodeSettingString(all map[string]json.RawMessage, key, fallback string) string {
	var s string
	if raw := all[key]; len(raw) > 0 && json.Unmarshal(raw, &s) == nil && strings.TrimSpace(s) != "" {
		return strings.TrimSpace(s)
	}
	return fallback
}
func (m *SettingsManager) Load(ctx context.Context) (*LoadedSettings, error) {
	reg, err := m.readRegistry(ctx)
	if err != nil {
		return nil, err
	}
	var allSettings map[string]json.RawMessage
	if m.settings != nil {
		allSettings, _ = m.settings.GetAll(ctx)
	}
	var legacy []ProfileRecord
	var legacyError string
	if text := decodeSettingString(allSettings, "profiles", ""); text != "" {
		if parsed, parseErr := parseLegacyProfiles(text); parseErr != nil {
			legacyError = parseErr.Error()
		} else {
			legacy = parsed
		}
	}
	sourceList := reg.Profiles
	if sourceList == nil {
		sourceList = legacy
	}
	byID, ordered := make(map[string]ProfileRecord, len(sourceList)), make([]ProfileRecord, len(sourceList))
	for i, p := range sourceList {
		norm := normalizeLandscapeProfile(p)
		byID[norm.ID], ordered[i] = norm, norm
	}
	telCfg := decodeSettingJSON(allSettings, "telemetry", reg.Telemetry, telemetry.Config{})
	telCfg.EndpointURL = strings.TrimRight(strings.TrimSpace(telCfg.EndpointURL), "/")
	bugCfg := bugreport.NormalizeConfig(decodeSettingJSON(allSettings, "bugReporting", reg.BugReporting, bugreport.Config{Mode: bugreport.ModeConsent}))
	prStyleCfg := DefaultPrWritingStyleConfig()
	if norm, normErr := NormalizePrWritingStyle(decodeSettingJSON(allSettings, "prWritingStyle", reg.PrWritingStyle, prStyleCfg)); normErr == nil {
		prStyleCfg = norm
	}
	return &LoadedSettings{
		Registry: reg, Profiles: byID, ProfileList: ordered, Legacy: legacy, LegacyError: legacyError,
		AgentMcp:    decodeSettingJSON[bool](allSettings, "agentMcp", nil, false),
		Executable:  decodeSettingString(allSettings, "executable", "sap-ade-sidecar"),
		RoleProfile: decodeSettingString(allSettings, "mcpRoleProfile", "full"),
		Telemetry:   telCfg, BugReporting: bugCfg, PrWritingStyle: prStyleCfg,
	}, nil
}
func (m *SettingsManager) TimeoutMs(cfg *LoadedSettings) int {
	if cfg != nil && cfg.Registry.TimeoutSeconds != nil && *cfg.Registry.TimeoutSeconds > 0 {
		return *cfg.Registry.TimeoutSeconds * 1000
	}
	return defaultTimeoutSeconds * 1000
}
func (m *SettingsManager) Projects(ctx context.Context) (ProjectsCatalog, error) {
	if m.ws == nil {
		return ProjectsCatalog{}, nil
	}
	res, err := m.ws.ListProjects(ctx)
	if err != nil {
		return ProjectsCatalog{}, err
	}
	local := make([]protocol.ProjectRef, 0, len(res.Projects))
	for _, p := range res.Projects {
		if p.HostId == "" || p.HostId == "local" {
			local = append(local, p)
		}
	}
	return ProjectsCatalog{Projects: local, ProjectsTruncated: res.Truncated}, nil
}
func (m *SettingsManager) resolveStoredCredentials(ctx context.Context, credKey string, silent bool) (*CredentialPair, error) {
	if credKey == "" {
		return nil, nil
	}
	fail := func(err error) (*CredentialPair, error) {
		if silent {
			return nil, nil
		}
		return nil, err
	}
	if !m.protection(ctx) {
		return fail(fmt.Errorf("Защищённое хранилище %s недоступно. Разблокируйте системное хранилище паролей.", m.hostName))
	}
	const readErr = "Не удалось прочитать сохранённые реквизиты. Введите логин и пароль заново в настройках SAP."
	raw, found, err := m.secrets.Get(ctx, credKey)
	var pair CredentialPair
	if err != nil || !found || json.Unmarshal([]byte(raw), &pair) != nil {
		return fail(errors.New(readErr))
	}
	valid, err := validateCredentialPair(pair)
	if err != nil {
		return fail(errors.New(readErr))
	}
	return &valid, nil
}
func (m *SettingsManager) CredentialsFor(ctx context.Context, profile ProfileRecord, silent bool) (ProfileRecord, error) {
	creds, err := m.resolveStoredCredentials(ctx, profile.CredentialKey, silent)
	if err != nil {
		return ProfileRecord{}, err
	}
	if creds != nil {
		profile.Credentials = creds
	}
	return profile, nil
}
func (m *SettingsManager) Snapshot(ctx context.Context, cfg *LoadedSettings, catalog ProjectsCatalog) SettingsSnapshot {
	timeoutSec := defaultTimeoutSeconds
	if cfg.Registry.TimeoutSeconds != nil && *cfg.Registry.TimeoutSeconds > 0 {
		timeoutSec = *cfg.Registry.TimeoutSeconds
	}
	pubProfiles := make([]PublicProfile, len(cfg.ProfileList))
	for i, p := range cfg.ProfileList {
		pubProfiles[i] = p.ToPublicProfile()
	}
	projSummaries := make([]ProjectSummary, len(catalog.Projects))
	for i, p := range catalog.Projects {
		projSummaries[i] = ProjectSummary{ID: p.ID, Name: firstNonEmptyStr(p.Name, p.ID), Path: p.Path}
	}
	legacyCount := 0
	for _, entry := range cfg.Legacy {
		if !slices.ContainsFunc(cfg.Registry.Profiles, func(p ProfileRecord) bool { return p.ID == entry.ID && sameProfileRoute(p, entry) }) {
			legacyCount++
		}
	}
	return SettingsSnapshot{
		Revision: cfg.Registry.Revision, AgentMcp: cfg.AgentMcp, TimeoutSeconds: timeoutSec, Profiles: pubProfiles,
		KeyringAvailable: m.protection(ctx), Projects: projSummaries, ProjectsTruncated: catalog.ProjectsTruncated,
		DefaultGit: cfg.Registry.DefaultGit, LegacyCount: legacyCount, LegacyError: nonEmptyStrPtr(cfg.LegacyError),
		Telemetry: cfg.Telemetry, BugReporting: cfg.BugReporting, PrWritingStyle: cfg.PrWritingStyle,
	}
}
func ProjectBranches(ctx context.Context, projectPath string) (branches []string, currentBranch *string, err error) {
	if strings.TrimSpace(projectPath) == "" {
		return nil, nil, errors.New("Выберите доступный локальный Git-проект в Projects.")
	}
	runCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	gitErr := func() error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errors.New("Не удалось прочитать локальные ветки Git-проекта.")
	}
	if prefixRes, err := gitworktree.RunGit(runCtx, []string{"rev-parse", "--show-prefix"}, gitworktree.GitRunOptions{Dir: projectPath}); err != nil || strings.TrimSpace(string(prefixRes.Stdout)) != "" {
		return nil, nil, gitErr()
	}
	res, err := gitworktree.RunGit(runCtx, []string{"for-each-ref", "--format=%(HEAD)\t%(refname:lstrip=2)", "refs/heads/"}, gitworktree.GitRunOptions{Dir: projectPath})
	if err != nil {
		return nil, nil, gitErr()
	}
	branches = []string{}
	for line := range strings.SplitSeq(strings.ReplaceAll(string(res.Stdout), "\r\n", "\n"), "\n") {
		if head, name, ok := strings.Cut(line, "\t"); ok {
			branches = append(branches, name)
			if head == "*" {
				b := name
				currentBranch = &b
			}
		}
	}
	return branches, currentBranch, nil
}
func validateGitChoice(ctx context.Context, choice *GitChoice, catalog ProjectsCatalog) (*GitChoice, error) {
	if choice == nil {
		return nil, nil
	}
	idx := slices.IndexFunc(catalog.Projects, func(p protocol.ProjectRef) bool { return p.ID == choice.ProjectID })
	if idx < 0 {
		return nil, errors.New("Выберите доступный локальный Git-проект в Projects.")
	}
	branch := strings.TrimSpace(choice.BaseBranch)
	branches, _, err := ProjectBranches(ctx, catalog.Projects[idx].Path)
	if err != nil {
		return nil, err
	}
	if branch != "" && !slices.Contains(branches, branch) {
		return nil, errors.New("Стартовая ветка больше не найдена в Git-проекте. Выберите другую ветку в настройках SAP.")
	}
	return &GitChoice{ProjectID: choice.ProjectID, BaseBranch: branch}, nil
}
func validateCredentialPair(pair CredentialPair) (CredentialPair, error) {
	user := strings.TrimSpace(pair.User)
	if user == "" || len(user) > 256 || strings.ContainsAny(user, ":\r\n\x00") ||
		pair.Password == "" || len(pair.Password) > 4096 || strings.ContainsAny(pair.Password, "\r\n\x00") {
		return CredentialPair{}, errors.New("Проверьте логин и пароль SAP. Оба значения должны занимать одну строку.")
	}
	return CredentialPair{User: user, Password: pair.Password}, nil
}
func resolveFileOrKeyCreds(inputCreds *CredentialPair, inputUserFile, inputPassFile *string, priorCredKey, priorUserFile, priorPassFile, fileErrMsg string) (credKey, userFile, passFile string, newCreds *CredentialPair, err error) {
	if inputCreds != nil {
		pair, err := validateCredentialPair(*inputCreds)
		if err != nil {
			return "", "", "", nil, err
		}
		return "", "", "", &pair, nil
	}
	hasUser, hasPass := inputUserFile != nil && strings.TrimSpace(*inputUserFile) != "", inputPassFile != nil && strings.TrimSpace(*inputPassFile) != ""
	if priorCredKey != "" && !hasUser && !hasPass {
		return priorCredKey, "", "", nil, nil
	}
	userFile, passFile = priorUserFile, priorPassFile
	if inputUserFile != nil {
		userFile = *inputUserFile
	}
	if inputPassFile != nil {
		passFile = *inputPassFile
	}
	if !filepath.IsAbs(userFile) || !filepath.IsAbs(passFile) {
		return "", "", "", nil, errors.New(fileErrMsg)
	}
	return "", userFile, passFile, nil, nil
}
func encodeATCPolicyFields(effThreshold, effAction string, keepCustomOffAction bool) (string, string, string) {
	if legacyMode := policyToLegacyATCGateMode(effThreshold, effAction); legacyMode != atcGateOff {
		return legacyMode, effThreshold, effAction
	}
	if keepCustomOffAction && effAction != atcGateActionWarn {
		return "", atcGateThresholdOff, effAction
	}
	return "", "", ""
}

type profileDraftInput struct {
	ID                  string                     `json:"id,omitempty"`
	Label               string                     `json:"label,omitempty"`
	System              string                     `json:"system,omitempty"`
	Client              string                     `json:"client,omitempty"`
	BaseURL             string                     `json:"baseUrl,omitempty"`
	Credentials         *CredentialPair            `json:"credentials,omitempty"`
	UserFile            *string                    `json:"userFile,omitempty"`
	PasswordFile        *string                    `json:"passwordFile,omitempty"`
	AllowedNamespaces   []string                   `json:"allowedNamespaces,omitempty"`
	Git                 *GitChoice                 `json:"git,omitempty"`
	ATCGateMode         string                     `json:"atcGateMode,omitempty"`
	ATCGateThreshold    string                     `json:"atcGateThreshold,omitempty"`
	ATCGateAction       string                     `json:"atcGateAction,omitempty"`
	DefaultCheckVariant string                     `json:"defaultCheckVariant,omitempty"`
	Tier                string                     `json:"tier,omitempty"`
	DefaultEnv          string                     `json:"defaultEnv,omitempty"`
	Environments        map[string]json.RawMessage `json:"environments,omitempty"`
	present             map[string]json.RawMessage
}

func (d profileDraftInput) has(field string) bool { return hasKey(d.present, field) }
func buildProfileDraft(input profileDraftInput, prior *ProfileRecord) (ProfileRecord, *CredentialPair, error) {
	id := uuid.NewString()
	if prior != nil && prior.ID != "" {
		id = prior.ID
	}
	label, system, client, baseURL := strings.TrimSpace(input.Label), strings.TrimSpace(input.System), strings.TrimSpace(input.Client), strings.TrimSpace(input.BaseURL)
	if label == "" || !profileSystemRe.MatchString(system) || !profileClientRe.MatchString(client) {
		return ProfileRecord{}, nil, errors.New("Укажите название профиля, ID системы и клиент из трёх цифр.")
	}
	normURL, err := canonical.GatewayURL(baseURL, false)
	if err != nil {
		return ProfileRecord{}, nil, err
	}
	rec := ProfileRecord{ID: id, Label: label, System: system, Client: client, BaseURL: normURL, Tier: strings.TrimSpace(input.Tier), DefaultEnv: strings.TrimSpace(input.DefaultEnv)}
	if prior != nil {
		if baseURL == prior.BaseURL {
			rec.BaseURL = prior.BaseURL
		}
		rec.Tier, rec.DefaultEnv = firstNonEmptyStr(input.Tier, prior.Tier), firstNonEmptyStr(input.DefaultEnv, prior.DefaultEnv)
		rec.ReadOnly, rec.AllowWrites = prior.ReadOnly, prior.AllowWrites
		rec.AllowedNamespaces = slices.Clone(prior.AllowedNamespaces)
		rec.ATCGateMode, rec.ATCGateThreshold, rec.ATCGateAction, rec.DefaultCheckVariant =
			prior.ATCGateMode, prior.ATCGateThreshold, prior.ATCGateAction, prior.DefaultCheckVariant
	}
	if input.has("allowedNamespaces") {
		if rec.AllowedNamespaces, err = abap.NormalizeCustomerNamespaces(input.AllowedNamespaces); err != nil {
			return ProfileRecord{}, nil, err
		}
	}
	if input.has("atcGateMode") || input.has("atcGateThreshold") || input.has("atcGateAction") {
		effThreshold, effAction := atcGateThresholdOff, atcGateActionWarn
		if prior != nil {
			effThreshold, effAction = resolveProfileATCPolicy(prior.ATCGateMode, prior.ATCGateThreshold, prior.ATCGateAction)
		}
		if input.has("atcGateMode") {
			normMode, err := normalizeATCGateMode(input.ATCGateMode)
			if err != nil {
				return ProfileRecord{}, nil, errors.New("Некорректный режим ATC-гейта. Допустимы: off, warn, block.")
			}
			effThreshold, effAction = legacyATCGateModeToPolicy(normMode)
		}
		if input.has("atcGateThreshold") {
			if effThreshold, err = normalizeATCGateThreshold(input.ATCGateThreshold); err != nil {
				return ProfileRecord{}, nil, errors.New("Некорректный порог ATC-гейта. Допустимы: off, p1, p2, p3.")
			}
		}
		if input.has("atcGateAction") {
			if effAction, err = normalizeATCGateAction(input.ATCGateAction); err != nil {
				return ProfileRecord{}, nil, errors.New("Некорректная реакция ATC-гейта. Допустимы: warn, block.")
			}
		}
		rec.ATCGateMode, rec.ATCGateThreshold, rec.ATCGateAction = encodeATCPolicyFields(effThreshold, effAction, input.has("atcGateAction"))
	}
	if input.has("defaultCheckVariant") {
		cv := strings.TrimSpace(input.DefaultCheckVariant)
		if len(cv) > 60 || strings.ContainsAny(cv, "\r\n\t\x00") {
			return ProfileRecord{}, nil, errors.New("Некорректное имя варианта проверки ATC (максимум 60 символов без управляющих знаков).")
		}
		rec.DefaultCheckVariant = cv
	}
	if prior != nil && !sameProfileRoute(rec, *prior) {
		return ProfileRecord{}, nil, errors.New("Шлюз, система и клиент закреплены за профилем. Для другой цели создайте профиль.")
	}
	var priorKey, priorUser, priorPass string
	if prior != nil {
		priorKey, priorUser, priorPass = prior.CredentialKey, prior.UserFile, prior.PasswordFile
	}
	credKey, userFile, passFile, creds, err := resolveFileOrKeyCreds(input.Credentials, input.UserFile, input.PasswordFile, priorKey, priorUser, priorPass, "Укажите абсолютные пути к файлам логина и пароля SAP.")
	if err != nil {
		return ProfileRecord{}, nil, err
	}
	rec.CredentialKey, rec.UserFile, rec.PasswordFile = credKey, userFile, passFile
	return rec, creds, nil
}
func sameRoute(a, b canonical.Route) bool {
	if strings.TrimSpace(a.System) != strings.TrimSpace(b.System) || strings.TrimSpace(a.Client) != strings.TrimSpace(b.Client) {
		return false
	}
	if ua, errA := canonical.GatewayURL(a.BaseURL, false); errA == nil {
		if ub, errB := canonical.GatewayURL(b.BaseURL, false); errB == nil {
			return ua == ub
		}
	}
	return strings.TrimRight(strings.TrimSpace(a.BaseURL), "/") == strings.TrimRight(strings.TrimSpace(b.BaseURL), "/")
}
func sameProfileRoute(a, b ProfileRecord) bool {
	return sameRoute(routeOfProfile(a), routeOfProfile(b))
}
func parseLegacyProfiles(text string) ([]ProfileRecord, error) {
	var entries []map[string]any
	if json.Unmarshal([]byte(text), &entries) != nil {
		return nil, errors.New("Проверьте JSON в настройке «Профили SAP».")
	}
	const invalidMsg = "Каждому профилю нужны уникальный id, label, system, клиент из трёх цифр, URL и абсолютные пути к файлам учётных данных."
	seen, out := map[string]struct{}{}, make([]ProfileRecord, 0, len(entries))
	for _, entry := range entries {
		id, label, system, client := strFromMap(entry, "id"), strFromMap(entry, "label"), strFromMap(entry, "system"), strFromMap(entry, "client")
		userFile, passwordFile := strFromMap(entry, "userFile"), strFromMap(entry, "passwordFile")
		normURL, urlErr := canonical.GatewayURL(strFromMap(entry, "baseUrl"), true)
		if hasKey(seen, id) || urlErr != nil || !profileIDRe.MatchString(id) || strings.TrimSpace(label) == "" ||
			!profileSystemRe.MatchString(system) || !profileClientRe.MatchString(client) || !filepath.IsAbs(userFile) || !filepath.IsAbs(passwordFile) {
			return nil, errors.New(invalidMsg)
		}
		rawAction := strFromMap(entry, "atcGateAction")
		effThreshold, effAction := resolveProfileATCPolicy(strFromMap(entry, "atcGateMode"), strFromMap(entry, "atcGateThreshold"), rawAction)
		atcMode, atcThreshold, atcAction := encodeATCPolicyFields(effThreshold, effAction, strings.TrimSpace(rawAction) != "")
		seen[id] = struct{}{}
		out = append(out, normalizeLandscapeProfile(ProfileRecord{
			ID: id, Label: label, System: system, Client: client, BaseURL: normURL, UserFile: userFile, PasswordFile: passwordFile,
			Tier:        strings.TrimSpace(strFromMap(entry, "tier")),
			ATCGateMode: atcMode, ATCGateThreshold: atcThreshold, ATCGateAction: atcAction,
			DefaultCheckVariant: strings.TrimSpace(strFromMap(entry, "defaultCheckVariant")), Verification: "legacy",
		}))
	}
	return out, nil
}
func resolveCredsOrFiles(creds *CredentialPair, userFile, passFile string) (string, string, error) {
	if creds != nil {
		return creds.User, creds.Password, nil
	}
	user, err := readCredentialFile(userFile)
	if err != nil {
		return "", "", err
	}
	pass, err := readCredentialFile(passFile)
	return user, pass, err
}
func buildClientSpec(baseURL, system, client, env, user, pass string, allowedNamespaces []string, timeoutMs int) sap.ClientSpec {
	timeout := time.Duration(defaultTimeoutSeconds) * time.Second
	if timeoutMs > 0 {
		timeout = time.Duration(timeoutMs) * time.Millisecond
	}
	ns := normalizeNamespaceSet(allowedNamespaces)
	if ns == nil {
		ns = map[string]bool{}
	}
	return sap.ClientSpec{BaseURL: baseURL, System: system, Client: client, Env: env, User: user, Password: pass, Timeout: timeout, AllowedNamespaces: ns}
}
func (m *SettingsManager) clientSpecForProfile(ctx context.Context, p ProfileRecord, timeoutMs int) (sap.ClientSpec, error) {
	resolved, err := m.CredentialsFor(ctx, p, false)
	if err != nil {
		return sap.ClientSpec{}, err
	}
	user, pass, err := resolveCredsOrFiles(resolved.Credentials, resolved.UserFile, resolved.PasswordFile)
	if err != nil {
		return sap.ClientSpec{}, err
	}
	return buildClientSpec(resolved.BaseURL, resolved.System, resolved.Client, string(resolved.PrimaryEnv()), user, pass, resolved.AllowedNamespaces, timeoutMs), nil
}

type PrWritingStyleMode string

const (
	PrWritingStyleModeInherit    PrWritingStyleMode = "inherit"
	PrWritingStyleModeCustom     PrWritingStyleMode = "custom"
	MaxPrWritingStyleCustomRunes                    = 4000
)

type PrWritingStyleConfig struct {
	Mode               PrWritingStyleMode `json:"mode"`
	CustomInstructions string             `json:"customInstructions"`
}

func DefaultPrWritingStyleConfig() PrWritingStyleConfig {
	return PrWritingStyleConfig{Mode: PrWritingStyleModeInherit}
}

var prWritingStyleSecretPatterns = []*regexp.Regexp{
	regexp.MustCompile(`(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:.*?-----END [A-Z0-9 ]*PRIVATE KEY-----)?`),
	regexp.MustCompile(`(?i)\bhttps?://[^\s:@/"'<>]+:[^\s@/"'<>]*@[^\s"'<>]*`),
	regexp.MustCompile(`(?i)\bAuthorization\s*:\s*(?:Bearer|Basic|Digest|Negotiate|Token)\s+[^\r\n,;]+`),
	regexp.MustCompile(`(?i)\bPRIVATE-TOKEN\s*:\s*[^\r\n,;]+`),
	regexp.MustCompile(`\b(?:glpat-[A-Za-z0-9_\-]{6,}|gloas-[A-Za-z0-9_\-]{6,}|glrt-[A-Za-z0-9_\-]{6,}|gldt-[A-Za-z0-9_\-]{6,}|ghp_[A-Za-z0-9]{6,}|gho_[A-Za-z0-9]{6,}|ghu_[A-Za-z0-9]{6,}|ghs_[A-Za-z0-9]{6,}|ghr_[A-Za-z0-9]{6,}|github_pat_[A-Za-z0-9_]{6,}|xox[baprs]-[A-Za-z0-9\-]{6,}|sk-(?:proj-|live-|test-)?[A-Za-z0-9_\-]{16,}|eyJ[A-Za-z0-9_\-]{4,}\.eyJ[A-Za-z0-9_\-]{4,}\.[A-Za-z0-9_\-]{4,})\b`),
	regexp.MustCompile(`(?i)\b(?:password|passwd|api_key|apikey|access_token|refresh_token|client_secret|private_token|private-token|sap_password|sap-password)\s*=\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"',;}\]]+)`),
}

func normalizePrWritingStyleMode(raw PrWritingStyleMode) (PrWritingStyleMode, error) {
	switch strings.ToLower(strings.TrimSpace(string(raw))) {
	case "", string(PrWritingStyleModeInherit):
		return PrWritingStyleModeInherit, nil
	case string(PrWritingStyleModeCustom):
		return PrWritingStyleModeCustom, nil
	}
	return "", fmt.Errorf("validation error: invalid prWritingStyle.mode %q", raw)
}
func normalizePrWritingStyleText(raw string) string {
	return strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(raw, "\r\n", "\n"), "\r", "\n"))
}
func NormalizePrWritingStyle(in PrWritingStyleConfig) (PrWritingStyleConfig, error) {
	mode, err := normalizePrWritingStyleMode(in.Mode)
	if err != nil {
		return PrWritingStyleConfig{}, err
	}
	trimmed := normalizePrWritingStyleText(in.CustomInstructions)
	if strings.ContainsAny(trimmed, "\x00\x1b") {
		return PrWritingStyleConfig{}, errors.New("validation error: prWritingStyle.customInstructions must not contain NUL or ESC control characters")
	}
	if utf8.RuneCountInString(trimmed) > MaxPrWritingStyleCustomRunes {
		return PrWritingStyleConfig{}, fmt.Errorf("validation error: prWritingStyle.customInstructions exceeds maximum length of %d characters", MaxPrWritingStyleCustomRunes)
	}
	if slices.ContainsFunc(prWritingStyleSecretPatterns, func(re *regexp.Regexp) bool { return re.MatchString(trimmed) }) {
		return PrWritingStyleConfig{}, errors.New("validation error: prWritingStyle.customInstructions must not contain embedded credentials, tokens, or secrets")
	}
	return PrWritingStyleConfig{Mode: mode, CustomInstructions: trimmed}, nil
}
func sanitizePrWritingStyleForSync(in *PrWritingStyleConfig) *PrWritingStyleConfig {
	if in == nil {
		return nil
	}
	mode, err := normalizePrWritingStyleMode(in.Mode)
	if err != nil {
		mode = PrWritingStyleModeInherit
	}
	cleaned := strings.TrimSpace(strings.NewReplacer("\x00", "", "\x1b", "").Replace(normalizePrWritingStyleText(in.CustomInstructions)))
	for _, re := range prWritingStyleSecretPatterns {
		cleaned = re.ReplaceAllString(cleaned, "[REDACTED_SECRET]")
	}
	if utf8.RuneCountInString(cleaned) > MaxPrWritingStyleCustomRunes {
		cleaned = strings.TrimSpace(string([]rune(cleaned)[:MaxPrWritingStyleCustomRunes]))
	}
	return &PrWritingStyleConfig{Mode: mode, CustomInstructions: cleaned}
}
func clonePrWritingStyleConfig(in *PrWritingStyleConfig) *PrWritingStyleConfig { return clonePtr(in) }
