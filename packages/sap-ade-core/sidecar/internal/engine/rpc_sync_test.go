package engine

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/protocol"
)

type syncTestLogEntry struct {
	Level, Message string
	Meta           map[string]any
}

type syncTestNotifier struct {
	noopNotifier
	mu       sync.Mutex
	logs     []syncTestLogEntry
	uiEvents []string
}

func (n *syncTestNotifier) Log(level, message string, meta map[string]any) error {
	n.mu.Lock()
	n.logs = append(n.logs, syncTestLogEntry{level, message, meta})
	n.mu.Unlock()
	return nil
}
func (n *syncTestNotifier) UIEvent(topic string, _ map[string]any) error {
	n.mu.Lock()
	n.uiEvents = append(n.uiEvents, topic)
	n.mu.Unlock()
	return nil
}
func (n *syncTestNotifier) allLogsJSON(t *testing.T) string {
	t.Helper()
	n.mu.Lock()
	defer n.mu.Unlock()
	b, err := json.Marshal(n.logs)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

type syncMemorySecrets struct {
	mu   sync.Mutex
	data map[string]string
}

func newSyncMemorySecrets() *syncMemorySecrets { return &syncMemorySecrets{data: map[string]string{}} }
func (s *syncMemorySecrets) ProtectionStatus(context.Context) (protocol.SecretProtectionStatus, error) {
	return protocol.SecretProtectionStatus{Protected: true}, nil
}
func (s *syncMemorySecrets) Get(_ context.Context, key string) (string, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v, ok := s.data[key]
	return v, ok, nil
}
func (s *syncMemorySecrets) Set(_ context.Context, key, value string) error {
	s.mu.Lock()
	s.data[key] = value
	s.mu.Unlock()
	return nil
}
func (s *syncMemorySecrets) Delete(_ context.Context, key string) error {
	s.mu.Lock()
	delete(s.data, key)
	s.mu.Unlock()
	return nil
}

func newSyncTestEngine(t *testing.T) (*Engine, *syncTestNotifier, *syncMemorySecrets) {
	t.Helper()
	notifier, secrets := &syncTestNotifier{}, newSyncMemorySecrets()
	eng, err := New(Options{StateDir: t.TempDir(), HostName: "SyncTestHost", Secrets: secrets, Notifier: notifier, KVStore: openTestMemorySQLite(t)})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	t.Cleanup(func() { _ = eng.Close() })
	return eng, notifier, secrets
}

func callSyncExport(t *testing.T, eng *Engine, params any) (SapSyncExportResult, []byte) {
	t.Helper()
	var raw json.RawMessage
	if params != nil {
		raw, _ = json.Marshal(params)
	}
	res := eng.CallRPC(context.Background(), "sap.sync.exportSnapshot", raw, nil)
	out := decodeRPCData[SapSyncExportResult](t, res)
	b, _ := json.Marshal(res.Data)
	return out, b
}

func callSyncImport(t *testing.T, eng *Engine, rawParams json.RawMessage) protocol.RpcCallResult {
	t.Helper()
	return eng.CallRPC(context.Background(), "sap.sync.importSnapshot", rawParams, nil)
}

func callSyncImportOK(t *testing.T, eng *Engine, params any) SapSyncImportResult {
	t.Helper()
	var raw json.RawMessage
	switch v := params.(type) {
	case string:
		raw = json.RawMessage(v)
	case json.RawMessage:
		raw = v
	default:
		raw, _ = json.Marshal(v)
	}
	return decodeRPCData[SapSyncImportResult](t, callSyncImport(t, eng, raw))
}

func TestSyncExportSnapshot_DeterministicOrderingAndBytes(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	engA, _, _ := newSyncTestEngine(t)
	engB, _, _ := newSyncTestEngine(t)

	timeout, ts, allowW, prdCaps := 90, "2026-06-01T10:00:00Z", true, policy.DefaultPRDCapabilities()
	profAlpha := ProfileRecord{
		ID: "alpha-sys", Label: "Alpha Landscape", System: "ALP", Client: "100", BaseURL: "https://sap-alpha.example.test",
		DefaultEnv: "DEV", AllowedNamespaces: []string{"ZAPP", "YUTIL"}, AllowWrites: &allowW, ATCGateMode: "warn", DefaultCheckVariant: "ZDEFAULT", UpdatedAt: FlexibleTimestamp(ts),
		Environments: map[string]LandscapeEnvironment{
			"PRD": {Env: "PRD", System: "ALP_P", Client: "300", BaseURL: "https://sap-alpha-prd.example.test", Enabled: true, Capabilities: &prdCaps},
			"DEV": {Env: "DEV", System: "ALP", Client: "100", BaseURL: "https://sap-alpha.example.test", Enabled: true},
		},
	}
	profBeta := ProfileRecord{ID: "beta-sys", Label: "Beta Landscape", System: "BET", Client: "200", BaseURL: "https://sap-beta.example.test", DefaultEnv: "DEV", AllowedNamespaces: []string{"ZCORE", "ZBASE"}, UpdatedAt: FlexibleTimestamp(ts)}

	regA := SettingsRegistry{SchemaVersion: settingsSchemaVersion, Revision: 3, UpdatedAt: FlexibleTimestamp(ts), TimeoutSeconds: &timeout, Profiles: []ProfileRecord{profBeta, profAlpha}, DefaultGit: &GitChoice{ProjectID: "proj-1", BaseBranch: "main"}}
	regB := SettingsRegistry{SchemaVersion: settingsSchemaVersion, Revision: 3, UpdatedAt: FlexibleTimestamp(ts), TimeoutSeconds: &timeout, Profiles: []ProfileRecord{profAlpha, profBeta}, DefaultGit: &GitChoice{ProjectID: "proj-1", BaseBranch: "main"}}
	regB.Profiles[0].AllowedNamespaces = []string{"YUTIL", "ZAPP"}
	regB.Profiles[1].AllowedNamespaces = []string{"ZBASE", "ZCORE"}
	if err := engA.settingsMgr.writeRegistry(ctx, regA); err != nil {
		t.Fatal(err)
	}
	if err := engB.settingsMgr.writeRegistry(ctx, regB); err != nil {
		t.Fatal(err)
	}

	ps1 := SapSyncProjectSetting{ProjectID: "ws-b", ProfileID: "beta-sys", DefaultEnv: "DEV", Transports: []string{"BETK900002", "BETK900001"}, AllowedNamespaces: []string{"ZCORE", "ZBASE"}}
	ps2 := SapSyncProjectSetting{ProjectID: "ws-a", ProfileID: "alpha-sys", DefaultEnv: "TEST", Transports: []string{"ALPK900010"}}
	if err := engA.saveProjectSettings(ctx, []SapSyncProjectSetting{ps1, ps2}); err != nil {
		t.Fatal(err)
	}
	if err := engB.saveProjectSettings(ctx, []SapSyncProjectSetting{ps2, ps1}); err != nil {
		t.Fatal(err)
	}

	resA1, bytesA1 := callSyncExport(t, engA, map[string]any{})
	_, bytesA2 := callSyncExport(t, engA, nil)
	resB, bytesB := callSyncExport(t, engB, map[string]any{})
	if !bytes.Equal(bytesA1, bytesA2) || !bytes.Equal(bytesA1, bytesB) {
		t.Fatalf("exports not byte-identical")
	}
	if resA1.Snapshot.Digest != resB.Snapshot.Digest || !strings.HasPrefix(resA1.Snapshot.Digest, "sha256:") ||
		len(resA1.Snapshot.Profiles) != 2 || resA1.Snapshot.Profiles[0].ID != "alpha-sys" ||
		len(resA1.Snapshot.ProjectSettings) != 2 || resA1.Snapshot.ProjectSettings[0].ProjectID != "ws-a" {
		t.Fatalf("unexpected export ordering/digest: %+v", resA1.Snapshot)
	}
	incFalse := false
	if filtered, _ := callSyncExport(t, engA, SapSyncExportParams{IncludeProjectSettings: &incFalse, IncludePolicies: &incFalse}); len(filtered.Snapshot.ProjectSettings) != 0 || filtered.Snapshot.Policies != nil {
		t.Fatalf("expected excluded projectSettings & policies, got %+v", filtered.Snapshot)
	}
}

func TestSyncImportSnapshot_IdempotentAndEndToEnd(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	srcEng, _, _ := newSyncTestEngine(t)
	dstEng, _, _ := newSyncTestEngine(t)

	timeout := 75
	_ = srcEng.settingsStore.Set(ctx, "agentMcp", true)
	_ = srcEng.settingsStore.Set(ctx, "mcpRoleProfile", "abap-author")
	if err := srcEng.settingsMgr.writeRegistry(ctx, SettingsRegistry{
		SchemaVersion: settingsSchemaVersion, Revision: 2, UpdatedAt: "2026-06-02T12:00:00Z", TimeoutSeconds: &timeout,
		DefaultGit: &GitChoice{ProjectID: "repo-1", BaseBranch: "develop"},
		Profiles:   []ProfileRecord{{ID: "dev-main", Label: "Main DEV", System: "D01", Client: "100", BaseURL: "https://sap-dev.example.test", CredentialKey: "sap-login-source-only-uuid", UpdatedAt: "2026-06-02T12:00:00Z"}},
	}); err != nil {
		t.Fatal(err)
	}
	if err := srcEng.saveProjectSettings(ctx, []SapSyncProjectSetting{{ProjectID: "proj-alpha", ProfileID: "dev-main", DefaultEnv: "DEV", Transports: []string{"D01K900100"}, UpdatedAt: "2026-06-02T12:00:00Z"}}); err != nil {
		t.Fatal(err)
	}
	defPol := policy.DefaultEnvPolicy()
	if err := srcEng.saveGlobalPolicies(ctx, &defPol); err != nil {
		t.Fatal(err)
	}

	exported, _ := callSyncExport(t, srcEng, nil)
	impReq := SapSyncImportParams{Snapshot: &exported.Snapshot}
	if imp1 := callSyncImportOK(t, dstEng, impReq); !imp1.Changed || imp1.RevisionBefore != 0 || imp1.RevisionAfter != 1 || imp1.Summary.AppliedCount != 4 {
		t.Fatalf("unexpected first import: %+v", imp1)
	}
	imp2 := callSyncImportOK(t, dstEng, impReq)
	if imp2.Changed || imp2.Summary.AppliedCount != 0 || imp2.Summary.ConflictCount != 0 || imp2.RevisionAfter != imp2.RevisionBefore || imp2.DigestAfter != imp2.DigestBefore {
		t.Fatalf("expected idempotent second import: %+v", imp2)
	}
	for _, sk := range imp2.Skipped {
		if sk.Reason != "unchanged" {
			t.Errorf("expected skipped reason unchanged, got %+v", sk)
		}
	}
}

func TestSyncImportSnapshot_MergeStrategiesDryRunAndPreservesLocalSecrets(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	eng, _, _ := newSyncTestEngine(t)

	localTimeout := 100
	if err := eng.settingsMgr.writeRegistry(ctx, SettingsRegistry{
		SchemaVersion: settingsSchemaVersion, Revision: 5, UpdatedAt: "2026-06-10T10:00:00Z", TimeoutSeconds: &localTimeout,
		Profiles: []ProfileRecord{
			{
				ID: "shared-prof", Label: "Local Label", System: "S01", Client: "100", BaseURL: "https://sap-s01.example.test",
				DefaultEnv: "DEV", CredentialKey: "sap-login-local-secret-key", UserFile: "/local/secrets/user.txt", PasswordFile: "/local/secrets/pass.txt",
				Verification: "verified-ok", UpdatedAt: "2026-06-10T10:00:00Z",
				Environments: map[string]LandscapeEnvironment{
					"DEV": {Env: "DEV", System: "S01", Client: "100", BaseURL: "https://sap-s01.example.test", Enabled: true, CredentialKey: "sap-login-local-secret-key", UserFile: "/local/secrets/user.txt", PasswordFile: "/local/secrets/pass.txt", Verification: "verified-ok"},
					"PRD": {Env: "PRD", System: "P01", Client: "300", BaseURL: "https://sap-p01.example.test", Enabled: true, CredentialKey: "sap-login-local-prd-key"},
				},
			},
			{ID: "local-only-prof", Label: "Local Only", System: "L01", Client: "100", BaseURL: "https://sap-local.example.test", CredentialKey: "sap-login-local-only", UpdatedAt: "2026-06-10T10:00:00Z"},
		},
	}); err != nil {
		t.Fatal(err)
	}

	wrongRev := 4
	olderSnap := SapSyncSnapshot{
		SchemaVersion: 1, Revision: 2, UpdatedAt: "2026-06-05T10:00:00Z",
		Settings: SapSyncGlobalSettings{AgentMcp: true, TimeoutSeconds: 60, McpRoleProfile: "read-only"},
		Profiles: []SapSyncProfile{{ID: "shared-prof", Label: "Older Remote Label", System: "S01", Client: "100", BaseURL: "https://sap-s01.example.test", DefaultEnv: "DEV", UpdatedAt: "2026-06-05T10:00:00Z"}},
	}
	reqMismatch, _ := json.Marshal(SapSyncImportParams{Snapshot: &olderSnap, ExpectedRevision: &wrongRev})
	if callSyncImport(t, eng, reqMismatch).OK {
		t.Fatalf("expected revision conflict error")
	}

	impOlder := callSyncImportOK(t, eng, SapSyncImportParams{Snapshot: &olderSnap, Strategy: "merge"})
	if impOlder.Changed || impOlder.RevisionAfter != 5 || impOlder.Summary.ConflictCount != 2 {
		t.Fatalf("expected kept_local with 2 conflicts: %+v", impOlder)
	}
	for _, c := range impOlder.Conflicts {
		if c.Resolution != "kept_local" {
			t.Errorf("expected kept_local: %+v", c)
		}
	}

	newerSnap := olderSnap
	newerSnap.UpdatedAt = "2026-06-15T10:00:00Z"
	newerSnap.Profiles = []SapSyncProfile{{
		ID: "shared-prof", Label: "Newer Remote Label", System: "S01", Client: "100", BaseURL: "https://sap-s01.example.test", DefaultEnv: "DEV", UpdatedAt: "2026-06-15T10:00:00Z",
		Environments: map[string]SapSyncLandscapeEnvironment{
			"DEV":  {Env: "DEV", System: "S01", Client: "100", BaseURL: "https://sap-s01.example.test", Enabled: true},
			"TEST": {Env: "TEST", System: "T01", Client: "200", BaseURL: "https://sap-t01.example.test", Enabled: true},
		},
	}}
	if impPL := callSyncImportOK(t, eng, SapSyncImportParams{Snapshot: &newerSnap, Strategy: "prefer-local"}); impPL.Changed || impPL.Summary.ConflictCount != 2 {
		t.Fatalf("prefer-local should not change state: %+v", impPL)
	}
	if impDry := callSyncImportOK(t, eng, SapSyncImportParams{Snapshot: &newerSnap, Strategy: "prefer-incoming", DryRun: true}); !impDry.DryRun || !impDry.Changed || impDry.RevisionAfter != 6 || impDry.Summary.AppliedCount != 2 {
		t.Fatalf("unexpected dryRun: %+v", impDry)
	}
	if cfgDry, err := eng.settingsMgr.Load(ctx); err != nil || cfgDry.Registry.Revision != 5 || cfgDry.Profiles["shared-prof"].Label != "Local Label" {
		t.Fatalf("dryRun mutated state: rev=%d err=%v", cfgDry.Registry.Revision, err)
	}

	expectedRev := 5
	callSyncImportOK(t, eng, SapSyncImportParams{Snapshot: &newerSnap, Strategy: "merge", ExpectedRevision: &expectedRev})
	cfgAfter, err := eng.settingsMgr.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	shared := cfgAfter.Profiles["shared-prof"]
	if cfgAfter.Registry.Revision != 6 || !hasKey(cfgAfter.Profiles, "local-only-prof") || shared.Label != "Newer Remote Label" ||
		shared.CredentialKey != "sap-login-local-secret-key" || shared.UserFile != "/local/secrets/user.txt" || shared.PasswordFile != "/local/secrets/pass.txt" ||
		shared.Verification != "verified-ok" || shared.Environments["PRD"].CredentialKey != "sap-login-local-prd-key" || !hasKey(shared.Environments, "TEST") {
		t.Fatalf("merge did not preserve local secrets/envs properly: rev=%d shared=%+v", cfgAfter.Registry.Revision, shared)
	}
}

func TestSyncSecretLeakDefenseInDepth(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	eng, notifier, secrets := newSyncTestEngine(t)

	const (
		secretPass    = "SuperSecretPass_9911!"
		secretToken   = "ghp_TopSecretBearerToken_8822"
		secretAPIKey  = "sk-live-secret-api-key-7733"
		secretAuthHdr = "Basic c2VjcmV0OnBhc3M="
		secretCredKey = "sap-login-internal-uuid-4455"
		secretUFile   = "/home/dev/.secrets/sap_user_file"
		secretPFile   = "/home/dev/.secrets/sap_pass_file"
	)
	_ = secrets.Set(ctx, secretCredKey, `{"user":"sapuser","password":"`+secretPass+`"}`)
	for k, v := range map[string]any{"agentMcp": true, "executable": "/usr/local/bin/custom-sidecar", "allowUnprotectedFileSecrets": true, "apiKey": secretAPIKey, "token": secretToken, "authorization": secretAuthHdr} {
		_ = eng.settingsStore.Set(ctx, k, v)
	}
	if err := eng.settingsMgr.writeRegistry(ctx, SettingsRegistry{
		SchemaVersion: settingsSchemaVersion, Revision: 1, UpdatedAt: "2026-06-01T00:00:00Z",
		Profiles: []ProfileRecord{{ID: "sec-prof", Label: "Secured Profile", System: "SEC", Client: "100", BaseURL: "https://sap-sec.example.test", DefaultEnv: "DEV", CredentialKey: secretCredKey, UserFile: secretUFile, PasswordFile: secretPFile, Credentials: &CredentialPair{User: "sapuser", Password: secretPass}}},
	}); err != nil {
		t.Fatal(err)
	}
	dirtyProjJSON := `{"proj-sec":{"projectId":"proj-sec","profileId":"sec-prof","defaultEnv":"DEV","password":"` + secretPass + `","token":"` + secretToken + `","apiKey":"` + secretAPIKey + `","authorization":"` + secretAuthHdr + `","userFile":"` + secretUFile + `","passwordFile":"` + secretPFile + `","worktreePath":"/home/dev/private-worktree"}}`
	if err := os.WriteFile(filepath.Join(eng.stateDir, sapProjectSettingsFile), []byte(dirtyProjJSON), 0o600); err != nil {
		t.Fatal(err)
	}

	exported, rawBytes := callSyncExport(t, eng, nil)
	exportedStr := string(rawBytes)
	for _, forbidden := range []string{secretPass, secretToken, secretAPIKey, secretAuthHdr, secretCredKey, secretUFile, secretPFile, "custom-sidecar", "allowUnprotectedFileSecrets", "private-worktree", `"password"`, `"credentials"`, `"userFile"`, `"passwordFile"`, `"credentialKey"`} {
		if strings.Contains(exportedStr, forbidden) {
			t.Fatalf("exported snapshot leaked %q", forbidden)
		}
	}
	if len(exported.Snapshot.Profiles) != 1 || exported.Snapshot.Profiles[0].SecretRef == nil || exported.Snapshot.Profiles[0].SecretRef.Mode != "stored" || exported.Snapshot.Profiles[0].SecretRef.RefID != "sap-profile:sec-prof:DEV" {
		t.Fatalf("unexpected secretRef: %+v", exported.Snapshot.Profiles)
	}

	for _, tc := range [][2]string{
		{"root password", `{"snapshot":{"schemaVersion":1,"password":"` + secretPass + `","profiles":[]}}`},
		{"settings apiKey", `{"snapshot":{"schemaVersion":1,"settings":{"apiKey":"` + secretAPIKey + `"},"profiles":[]}}`},
		{"profile credentials", `{"snapshot":{"schemaVersion":1,"profiles":[{"id":"p1","label":"P1","system":"S01","client":"100","baseUrl":"https://sap.example.test","credentials":{"user":"u","password":"p"}}]}}`},
		{"env token", `{"snapshot":{"schemaVersion":1,"profiles":[{"id":"p1","label":"P1","system":"S01","client":"100","baseUrl":"https://sap.example.test","environments":{"DEV":{"env":"DEV","system":"S01","client":"100","baseUrl":"https://sap.example.test","enabled":true,"token":"` + secretToken + `"}}}]}}`},
		{"projectSetting authorization", `{"snapshot":{"schemaVersion":1,"profiles":[],"projectSettings":[{"projectId":"w1","authorization":"` + secretAuthHdr + `"}]}}`},
		{"profile privateKey", `{"snapshot":{"schemaVersion":1,"profiles":[{"id":"p1","label":"P1","system":"S01","client":"100","baseUrl":"https://sap.example.test","privateKey":"-----BEGIN KEY-----"}]}}`},
		{"embedded credentials in baseUrl", `{"snapshot":{"schemaVersion":1,"profiles":[{"id":"p1","label":"P1","system":"S01","client":"100","baseUrl":"https://user:` + secretPass + `@sap.example.test"}]}}`},
	} {
		t.Run(tc[0], func(t *testing.T) {
			if callSyncImport(t, eng, json.RawMessage(tc[1])).OK {
				t.Fatalf("expected rejection for %s", tc[0])
			}
			if cfg, err := eng.settingsMgr.Load(ctx); err != nil || cfg.Registry.Revision != 1 || hasKey(cfg.Profiles, "p1") {
				t.Fatalf("partial mutation after rejection (%s): rev=%d err=%v", tc[0], cfg.Registry.Revision, err)
			}
		})
	}
	logsJSON := notifier.allLogsJSON(t)
	for _, secret := range []string{secretPass, secretToken, secretAPIKey, secretAuthHdr, secretCredKey} {
		if strings.Contains(logsJSON, secret) {
			t.Fatalf("notifier logs leaked %q", secret)
		}
	}
}

func TestSyncImportSnapshot_ValidationErrors(t *testing.T) {
	t.Parallel()
	eng, _, _ := newSyncTestEngine(t)
	for _, tc := range [][2]string{
		{"missing snapshot", `{}`},
		{"null snapshot", `{"snapshot":null}`},
		{"wrong schemaVersion 2", `{"snapshot":{"schemaVersion":2,"profiles":[]}}`},
		{"wrong schemaVersion 0", `{"snapshot":{"schemaVersion":0,"profiles":[]}}`},
		{"invalid strategy", `{"strategy":"overwrite-all","snapshot":{"schemaVersion":1,"profiles":[]}}`},
		{"invalid timeoutSeconds 0", `{"snapshot":{"schemaVersion":1,"settings":{"timeoutSeconds":0},"profiles":[]}}`},
		{"invalid timeoutSeconds 999", `{"snapshot":{"schemaVersion":1,"settings":{"timeoutSeconds":999},"profiles":[]}}`},
		{"invalid mcpRoleProfile", `{"snapshot":{"schemaVersion":1,"settings":{"mcpRoleProfile":"superadmin"},"profiles":[]}}`},
		{"invalid client", `{"snapshot":{"schemaVersion":1,"profiles":[{"id":"p1","label":"P1","system":"S01","client":"10","baseUrl":"https://sap.example.test"}]}}`},
		{"invalid baseUrl", `{"snapshot":{"schemaVersion":1,"profiles":[{"id":"p1","label":"P1","system":"S01","client":"100","baseUrl":"not-a-url"}]}}`},
		{"duplicate profile id", `{"snapshot":{"schemaVersion":1,"profiles":[{"id":"p1","label":"P1","system":"S01","client":"100","baseUrl":"https://sap.example.test"},{"id":"p1","label":"P1b","system":"S01","client":"100","baseUrl":"https://sap.example.test"}]}}`},
		{"unknown env in profile", `{"snapshot":{"schemaVersion":1,"profiles":[{"id":"p1","label":"P1","system":"S01","client":"100","baseUrl":"https://sap.example.test","defaultEnv":"STAGE"}]}}`},
		{"unknown env in environments", `{"snapshot":{"schemaVersion":1,"profiles":[{"id":"p1","label":"P1","system":"S01","client":"100","baseUrl":"https://sap.example.test","environments":{"STAGE":{"env":"STAGE","system":"S01","client":"100","baseUrl":"https://sap.example.test","enabled":true}}}]}}`},
		{"unknown env in projectSettings", `{"snapshot":{"schemaVersion":1,"profiles":[],"projectSettings":[{"projectId":"w1","defaultEnv":"STAGE"}]}}`},
		{"unknown env in policies", `{"snapshot":{"schemaVersion":1,"profiles":[],"policies":{"schemaVersion":1,"environments":{"STAGE":{"read":"allow","dryRun":"allow","local":"allow","write":"deny","cts":"deny","destructive":"deny","operations":{}}}}}}`},
		{"invalid atcGateMode", `{"snapshot":{"schemaVersion":1,"profiles":[{"id":"p1","label":"P1","system":"S01","client":"100","baseUrl":"https://sap.example.test","atcGateMode":"invalid"}]}}`},
		{"invalid atcGateThreshold", `{"snapshot":{"schemaVersion":1,"profiles":[{"id":"p1","label":"P1","system":"S01","client":"100","baseUrl":"https://sap.example.test","atcGateThreshold":"p4"}]}}`},
		{"invalid atcGateAction", `{"snapshot":{"schemaVersion":1,"profiles":[{"id":"p1","label":"P1","system":"S01","client":"100","baseUrl":"https://sap.example.test","atcGateAction":"deny"}]}}`},
		{"invalid project atcGateThreshold", `{"snapshot":{"schemaVersion":1,"profiles":[],"projectSettings":[{"projectId":"w1","atcGateThreshold":"p9"}]}}`},
		{"invalid project atcGateAction", `{"snapshot":{"schemaVersion":1,"profiles":[],"projectSettings":[{"projectId":"w1","atcGateAction":"fail"}]}}`},
	} {
		t.Run(tc[0], func(t *testing.T) {
			if callSyncImport(t, eng, json.RawMessage(tc[1])).OK {
				t.Fatalf("expected validation error for %s", tc[0])
			}
		})
	}
}

func TestSyncImportSnapshot_LegacyEnvNormalization(t *testing.T) {
	t.Parallel()
	eng, _, _ := newSyncTestEngine(t)
	legacyImport := `{"snapshot":{"schemaVersion":1,"updatedAt":"2026-06-20T12:00:00Z","profiles":[{"id":"legacy-land","label":"Legacy Landscape","system":"T01","client":"200","baseUrl":"https://sap-legacy-test.example.test","defaultEnv":"QAS","environments":{"QAS":{"env":"QAS","system":"Q99","client":"999","baseUrl":"https://sap-old-alias.example.test","enabled":true},"TEST":{"env":"TEST","system":"T01","client":"200","baseUrl":"https://sap-canonical-test.example.test","enabled":true},"PROD":{"env":"PROD","system":"P01","client":"300","baseUrl":"https://sap-canonical-prd.example.test","enabled":true}}}],"projectSettings":[{"projectId":"proj-legacy","profileId":"legacy-land","defaultEnv":"QAS"}],"policies":{"schemaVersion":1,"environments":{"QAS":{"read":"allow","dryRun":"allow","local":"allow","write":"deny","cts":"deny","destructive":"deny","operations":{}},"PROD":{"read":"allow","dryRun":"deny","local":"deny","write":"deny","cts":"deny","destructive":"deny","operations":{}}}}}}`
	callSyncImportOK(t, eng, legacyImport)
	exported, rawBytes := callSyncExport(t, eng, nil)
	if strings.Contains(string(rawBytes), "QAS") || strings.Contains(string(rawBytes), "PROD") {
		t.Fatalf("exported snapshot leaked legacy aliases")
	}
	p := exported.Snapshot.Profiles[0]
	if p.DefaultEnv != "TEST" || p.Environments["TEST"].System != "T01" || p.Environments["TEST"].BaseURL != "https://sap-canonical-test.example.test" ||
		p.Environments["PRD"].System != "P01" || exported.Snapshot.ProjectSettings[0].DefaultEnv != "TEST" ||
		exported.Snapshot.Policies == nil || !hasKey(exported.Snapshot.Policies.Environments, policy.EnvTEST) || !hasKey(exported.Snapshot.Policies.Environments, policy.EnvPRD) {
		t.Fatalf("legacy env normalization failed: %+v", exported.Snapshot)
	}
}

func TestSyncFlexibleATCPolicy_RoundTripAndLegacyCompat(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	srcEng, _, _ := newSyncTestEngine(t)
	dstEng, _, _ := newSyncTestEngine(t)
	ts := "2026-06-21T12:00:00Z"
	if err := srcEng.settingsMgr.writeRegistry(ctx, SettingsRegistry{
		SchemaVersion: settingsSchemaVersion, Revision: 1, UpdatedAt: FlexibleTimestamp(ts),
		Profiles: []ProfileRecord{
			{ID: "p-flex", Label: "Flexible ATC", System: "D01", Client: "100", BaseURL: "https://sap-dev.example.test", DefaultEnv: "DEV", ATCGateThreshold: "p2", ATCGateAction: "block", DefaultCheckVariant: "Z_STRICT", UpdatedAt: FlexibleTimestamp(ts)},
			{ID: "p-legacy-warn", Label: "Legacy Warn", System: "D02", Client: "100", BaseURL: "https://sap-dev2.example.test", DefaultEnv: "DEV", ATCGateMode: "warn", DefaultCheckVariant: "Z_WARN", UpdatedAt: FlexibleTimestamp(ts)},
		},
	}); err != nil {
		t.Fatal(err)
	}
	if err := srcEng.saveProjectSettings(ctx, []SapSyncProjectSetting{{ProjectID: "proj-flex", ProfileID: "p-flex", DefaultEnv: "DEV", ATCGateThreshold: "p3", ATCGateAction: "warn", DefaultCheckVariant: "Z_PROJ", UpdatedAt: ts}}); err != nil {
		t.Fatal(err)
	}

	exported, rawBytes := callSyncExport(t, srcEng, nil)
	if !strings.HasPrefix(exported.Snapshot.Digest, "sha256:") || strings.Contains(string(rawBytes), "sha256:sha256:") {
		t.Fatalf("unexpected digest: %q", exported.Snapshot.Digest)
	}
	pFlex, pLeg, ps := exported.Snapshot.Profiles[0], exported.Snapshot.Profiles[1], exported.Snapshot.ProjectSettings[0]
	if pFlex.ATCGateThreshold != "p2" || pFlex.ATCGateAction != "block" || pFlex.ATCGateMode != "block" ||
		pLeg.ATCGateThreshold != "p3" || pLeg.ATCGateAction != "warn" || pLeg.ATCGateMode != "warn" ||
		ps.ATCGateThreshold != "p3" || ps.ATCGateAction != "warn" || ps.ATCGateMode != "warn" {
		t.Fatalf("unexpected exported ATC policies: %+v %+v %+v", pFlex, pLeg, ps)
	}

	impReq := SapSyncImportParams{Snapshot: &exported.Snapshot}
	callSyncImportOK(t, dstEng, impReq)
	if imp2 := callSyncImportOK(t, dstEng, impReq); imp2.Changed || imp2.Summary.AppliedCount != 0 {
		t.Fatalf("expected idempotent 2nd import: %+v", imp2)
	}

	legacyOnly := `{"strategy":"prefer-incoming","snapshot":{"schemaVersion":1,"updatedAt":"2026-06-22T12:00:00Z","profiles":[{"id":"p-legacy-only","label":"Legacy Only","system":"D03","client":"100","baseUrl":"https://sap-dev3.example.test","atcGateMode":"block"}]}}`
	callSyncImportOK(t, dstEng, legacyOnly)
	if leg2 := callSyncImportOK(t, dstEng, legacyOnly); leg2.Changed {
		t.Fatalf("expected idempotent legacy-only re-import: %+v", leg2)
	}
	cfg, _ := dstEng.settingsMgr.Load(ctx)
	if p := cfg.Profiles["p-legacy-only"]; p.ATCGateThreshold != "p1" || p.ATCGateAction != "block" || p.ATCGateMode != "block" {
		t.Fatalf("expected legacy block -> p1+block: %+v", p)
	}

	dstExp1, _ := callSyncExport(t, dstEng, nil)
	callSyncImportOK(t, dstEng, `{"strategy":"prefer-incoming","snapshot":{"schemaVersion":1,"updatedAt":"2026-06-23T12:00:00Z","profiles":[{"id":"p-flex","label":"Flexible ATC","system":"D01","client":"100","baseUrl":"https://sap-dev.example.test","defaultEnv":"DEV","atcGateThreshold":"p3","atcGateAction":"block","defaultCheckVariant":"Z_STRICT"}]}}`)
	if dstExp2, _ := callSyncExport(t, dstEng, nil); dstExp1.Snapshot.Digest == dstExp2.Snapshot.Digest {
		t.Fatalf("expected digest change on threshold p2->p3")
	}
}
