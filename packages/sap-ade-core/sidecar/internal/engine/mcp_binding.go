package engine

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"unicode"

	"sap-ade-sidecar/internal/agentmcp"
	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sappr"
)

const (
	ErrCodeSandboxCommitUnsupported = "SANDBOX_COMMIT_UNSUPPORTED"
	msgSandboxCommitUnsupported     = "Запись в песочницу (commit: true) не поддерживается в 1.4.0 (перенесена в 1.6.0 как отдельный процесс вне PR). Используйте commit: false для чтения/проверки или sap_pr_commit для изменения через PR."
	ErrCodeProfileOverrideForbidden = "PROFILE_OVERRIDE_FORBIDDEN"
	neutralProfileLabel             = "SAP-профиль"
)

type ProfileChoice struct {
	ID             string   `json:"id"`
	Label          string   `json:"label"`
	System         string   `json:"system,omitempty"`
	DuplicateLabel bool     `json:"duplicateLabel,omitempty"`
	AvailableEnvs  []string `json:"availableEnvs"`
	Verified       bool     `json:"verified"`
}

var (
	reURLLike               = regexp.MustCompile(`(?i)(?:https?|ftp|sap)://\S+|www\.\S+`)
	reEmailOrLogin          = regexp.MustCompile(`(?i)\S+@\S+\.\S+|\b(?:user|login|pass|password|pwd|token|secret|apikey|api_key|bearer)\s*[:=]\s*\S+`)
	reTokenLike             = regexp.MustCompile(`(?i)\b(?:glpat-|ghp_|sk-|xox[baprs]-|bearer\s+)[A-Za-z0-9._-]{6,}\b|[A-Za-z0-9+/=_-]{32,}`)
	reUnsafeProfileID       = regexp.MustCompile(`(?i)(?:://|@|[?#]|password=|token=|secret=|bearer\s)`)
	reSafeProfileSID        = regexp.MustCompile(`^[A-Z0-9][A-Z0-9_-]{0,19}$`)
	uiOnlyBindingErrorCodes = map[string]bool{
		ErrCodeBindingUndoExpired: true, ErrCodeBindingWorkNotFound: true, ErrCodeBindingWorkTargetUnk: true,
		ErrCodeBindingOwnerMismatch: true, ErrCodeBindingOwnerConflict: true,
	}
)

func isPublicProfileID(id string) bool {
	if id == "" || len(id) > 128 || reUnsafeProfileID.MatchString(id) {
		return false
	}
	return strings.IndexFunc(id, func(r rune) bool { return unicode.IsControl(r) || unicode.IsSpace(r) }) < 0
}

func sanitizeProfileChoiceLabel(raw string) string {
	var b strings.Builder
	b.Grow(len(raw))
	for _, r := range raw {
		if unicode.IsControl(r) {
			b.WriteRune(' ')
		} else {
			b.WriteRune(r)
		}
	}
	cleaned := strings.TrimSpace(strings.Join(strings.Fields(b.String()), " "))
	if cleaned == "" || reURLLike.MatchString(cleaned) || reEmailOrLogin.MatchString(cleaned) || reTokenLike.MatchString(cleaned) {
		return neutralProfileLabel
	}
	if runes := []rune(cleaned); len(runes) > 120 {
		cleaned = strings.TrimSpace(string(runes[:120]))
	}
	return cleaned
}

func sanitizeProfileChoiceSystem(raw string) string {
	if cleaned := strings.ToUpper(strings.TrimSpace(raw)); reSafeProfileSID.MatchString(cleaned) {
		return cleaned
	}
	return ""
}

func buildProfileChoices(cfg *LoadedSettings) []ProfileChoice {
	if cfg == nil || len(cfg.ProfileList) == 0 {
		return []ProfileChoice{}
	}
	seen, labelCounts := make(map[string]bool, len(cfg.ProfileList)), make(map[string]int, len(cfg.ProfileList))
	out := make([]ProfileChoice, 0, len(cfg.ProfileList))
	for _, p := range cfg.ProfileList {
		norm := normalizeLandscapeProfile(p)
		id := strings.TrimSpace(norm.ID)
		if !isPublicProfileID(id) || seen[id] {
			continue
		}
		seen[id] = true
		avail := norm.AvailableEnvs()
		if avail == nil {
			avail = []string{}
		}
		label := sanitizeProfileChoiceLabel(norm.Label)
		out = append(out, ProfileChoice{
			ID: id, Label: label, System: sanitizeProfileChoiceSystem(norm.System), AvailableEnvs: avail,
			Verified: !strings.EqualFold(strings.TrimSpace(norm.Verification), "unverified") && len(avail) > 0,
		})
		if label != neutralProfileLabel {
			labelCounts[strings.ToLower(label)]++
		}
	}
	for i := range out {
		if out[i].Label != neutralProfileLabel && labelCounts[strings.ToLower(out[i].Label)] > 1 {
			out[i].DuplicateLabel = true
		}
	}
	return out
}

func duplicateProfileLabelWarnings(choices []ProfileChoice) []string {
	groups := make(map[string][]ProfileChoice)
	for _, c := range choices {
		if c.DuplicateLabel {
			k := strings.ToLower(c.Label)
			groups[k] = append(groups[k], c)
		}
	}
	if len(groups) == 0 {
		return nil
	}
	keys := make([]string, 0, len(groups))
	for k := range groups {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	warnings := make([]string, 0, len(keys))
	for _, k := range keys {
		items := groups[k]
		sort.Slice(items, func(i, j int) bool {
			if items[i].System != items[j].System {
				return items[i].System < items[j].System
			}
			return items[i].ID < items[j].ID
		})
		parts := make([]string, len(items))
		for i, item := range items {
			parts[i] = fmt.Sprintf("id=%s, system=%s", item.ID, firstNonEmptyStr(item.System, "unknown"))
		}
		warnings = append(warnings, fmt.Sprintf("Duplicate SAP profile label %q: distinguished by system/id (%s).", items[0].Label, strings.Join(parts, "; ")))
	}
	return warnings
}

func (b *engineMCPBackend) resolveReadProfile(ctx context.Context, rc *ResolvedContext, args map[string]any, tool string) (*ProfileRecord, error) {
	rawID := strings.TrimSpace(strFromMap(args, "profileId"))
	if rawID == "" {
		if rc == nil || rc.Profile == nil {
			return nil, errors.New("Выберите профиль SAP.")
		}
		return rc.Profile, nil
	}
	if !agentmcp.IsReadOnlyTool(tool) {
		return nil, bindingError(ErrCodeProfileOverrideForbidden, fmt.Sprintf("Переключение profileId запрещено для мутирующего или записывающего инструмента %s. Используйте profileId только для read-only запросов или перепривяжите тред через sap_bind_system.", tool), nil)
	}
	if !isPublicProfileID(rawID) {
		return nil, bindingError(ErrCodeInvalidBindingParams, msgInvalidBindParamsMCP, nil)
	}
	if rc != nil && rc.Profile != nil && strings.TrimSpace(rc.Profile.ID) == rawID {
		return rc.Profile, nil
	}
	if b == nil || b.engine == nil || b.engine.settingsMgr == nil {
		return nil, errors.New("Настройки SAP не инициализированы.")
	}
	cfg, err := b.engine.settingsMgr.Load(ctx)
	if err != nil {
		return nil, err
	}
	prof, ok := cfg.Profiles[rawID]
	if cfg == nil || !ok {
		return nil, fmt.Errorf("Профиль SAP %q не найден.", rawID)
	}
	norm := normalizeLandscapeProfile(prof)
	if strings.EqualFold(strings.TrimSpace(norm.Verification), "unverified") || len(norm.AvailableEnvs()) == 0 {
		return nil, bindingError(ErrCodeProfileUnverified, msgProfileUnverified, nil)
	}
	return &norm, nil
}

func (b *engineMCPBackend) ResolveReadProfile(ctx context.Context, _ *agentmcp.Scope, profileID string, tool string) (*policy.ProfileInfo, diagnostics.Credentials, error) {
	prof, err := b.resolveReadProfile(ctx, nil, map[string]any{"profileId": profileID}, tool)
	if err != nil {
		return nil, diagnostics.Credentials{}, err
	}
	info := &policy.ProfileInfo{ID: prof.ID, Env: string(prof.PrimaryEnv()), Label: prof.Label, System: prof.System, Client: prof.Client, Tier: prof.Tier}
	var creds diagnostics.Credentials
	if b != nil && b.engine != nil && b.engine.settingsMgr != nil {
		if resolved, cErr := b.engine.settingsMgr.CredentialsFor(ctx, *prof, false); cErr == nil && resolved.Credentials != nil {
			creds = diagnostics.Credentials{User: resolved.Credentials.User, Password: resolved.Credentials.Password}
		}
	}
	return info, creds, nil
}

func (b *engineMCPBackend) loadReadTarget(ctx context.Context, scope *agentmcp.Scope, args map[string]any, tool string) (*ResolvedContext, *ResolvedLandscapeTarget, error) {
	return b.loadReadTargetWithTool(ctx, scope, args, tool, tool)
}

func (b *engineMCPBackend) loadReadTargetWithTool(ctx context.Context, scope *agentmcp.Scope, args map[string]any, mcpTool, policyTool string) (*ResolvedContext, *ResolvedLandscapeTarget, error) {
	var (
		rc  *ResolvedContext
		err error
	)
	if strings.TrimSpace(strFromMap(args, "profileId")) == "" {
		if rc, err = b.loadBoundAgentContext(ctx, scope, true); err != nil {
			return nil, nil, err
		}
	} else {
		if scope == nil || strings.TrimSpace(scope.WorktreeRoot) == "" {
			return nil, nil, errors.New("Open the MCP server for one registered local Git worktree.")
		}
		ws, wsErr := b.engine.agentWorkspaceForPath(ctx, scope.WorktreeRoot)
		if wsErr != nil {
			return nil, nil, wsErr
		}
		if rc, err = b.loadBoundAgentContext(ctx, scope, true); err != nil {
			rc = &ResolvedContext{Workspace: ws, ThreadID: strings.TrimSpace(scope.ThreadID)}
		}
	}
	prof, err := b.resolveReadProfile(ctx, rc, args, mcpTool)
	if err != nil {
		return nil, nil, err
	}
	target, err := b.engine.resolveReadTarget(ctx, prof, strFromMap(args, "targetEnv"), policyTool)
	return rc, target, err
}

func sanitizeMCPError(err error) error {
	var de *sappr.DomainError
	if err != nil && errors.As(err, &de) && de != nil {
		if uiOnlyBindingErrorCodes[de.Code] {
			return bindingError(ErrCodeBindingStateUnknown, msgBindingStateUnknown, nil)
		}
		if de.Code == ErrCodeInvalidBindingParams {
			return bindingError(ErrCodeInvalidBindingParams, msgInvalidBindParamsMCP, nil)
		}
	}
	return err
}

func (b *engineMCPBackend) toolBindSystem(ctx context.Context, scope *agentmcp.Scope, args map[string]any) (any, error) {
	if scope == nil || strings.TrimSpace(scope.WorktreeRoot) == "" || strings.TrimSpace(scope.ThreadID) == "" {
		return nil, bindingError(ErrCodeThreadRequired, msgThreadRequired, nil)
	}
	rawID, exists := args["profileId"]
	profileID, ok := rawID.(string)
	if len(args) != 1 || !exists || !ok || !isPublicProfileID(profileID) {
		return nil, bindingError(ErrCodeInvalidBindingParams, msgInvalidBindParamsMCP, nil)
	}
	ws, err := b.engine.agentWorkspaceForPath(ctx, scope.WorktreeRoot)
	if err != nil {
		return nil, sanitizeMCPError(err)
	}
	res, err := b.engine.BindSystemForAgent(ctx, &protocol.RpcCaller{WorkspaceId: ws.ID, ThreadId: strings.TrimSpace(scope.ThreadID), Surface: "agent"}, profileID)
	if err != nil {
		return nil, sanitizeMCPError(err)
	}
	return res.ThreadBindingView, nil
}
