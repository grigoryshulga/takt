package bugreport

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"sap-ade-sidecar/internal/httputil"
	"sap-ade-sidecar/internal/telemetry"
)

type GlabClientOptions struct {
	Binary, WorkDir      string
	LookPath             func(string) (string, error)
	Timeout              time.Duration
	ArgsPrefix, ExtraEnv []string
}
type GlabClient struct{ GlabClientOptions }
type Options struct {
	Config                                 Config
	SidecarVersion, TaktVersion, OS        string
	HTTPClient                             *http.Client
	GlabClient                             *GlabClient
	Timeout, DedupeWindow, RateLimitWindow time.Duration
	MaxReportsPerWindow, MaxStoredReports  int
	Now                                    func() time.Time
	EnvLookup                              func(string) string
}
type Manager struct {
	mu              sync.Mutex
	opts            Options
	records         []Record
	inFlight        map[string]bool
	submissionTimes []time.Time
	seq             int64
}
type TransportError struct {
	Code              ErrorCode
	Message, Hint     string
	RetryAfterSeconds int
	movedProject      bool
}
type glabResp struct {
	ID, IID                             int64
	State, Title, Description, Username string
	WebURL                              string `json:"web_url"`
	Path                                string `json:"path_with_namespace"`
}

func (e *TransportError) Error() string { return cmp.Or(e.Message, string(e.Code)) }

var (
	validModes                              = map[Mode]Mode{"": ModeConsent, ModeConsent: ModeConsent, ModeOff: ModeOff, ModeAuto: ModeAuto}
	hostRe, projRe, safeFPRe                = regexp.MustCompile(`(?i)^(?:https?://)?([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::(?:[1-9]\d{0,3}|[1-5]\d{4}|6[0-4]\d{3}|65[0-4]\d{2}|655[0-2]\d|6553[0-5]))?)/?$`), regexp.MustCompile(`^[^\s/?#-][^\s/?#]*(?:/[^\s/?#]+)+$`), regexp.MustCompile(`^[0-9a-f]{16,64}$`)
	mlSpacesRe, mlSrcRe, mlDatRe, mlNLRe    = regexp.MustCompile(`[ \t]{2,}`), regexp.MustCompile(`(?:\[REDACTED_SOURCE\][ \t]*\n){2,}`), regexp.MustCompile(`(?:\[REDACTED_DATA\][ \t]*\n){2,}`), regexp.MustCompile(`\n{3,}`)
	err429Re, err401Re, err405Re, err4034Re = regexp.MustCompile(`(?:^|[^:\d])429\b`), regexp.MustCompile(`(?:^|[^:\d])401\b`), regexp.MustCompile(`(?:^|[^:\d])405\b`), regexp.MustCompile(`(?:^|[^:\d])40[34]\b`)
	sanitizeRules                           = []struct {
		re        *regexp.Regexp
		repl, cat string
	}{
		{regexp.MustCompile(`(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?-----END [A-Z0-9 ]*PRIVATE KEY-----`), "[REDACTED_KEY]", "pem_private_key"}, {regexp.MustCompile(`(?s)(?:^|\n)(?:---\s+[^\n]*\n\+\+\+\s+[^\n]*\n)?@@\s*-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s*@@.*|@@\s*-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s*@@[^\r\n]*`), "\n[REDACTED_SOURCE]", "diff"}, {regexp.MustCompile(`(?is)\b(?:CLASS\s+[A-Z0-9_/]+\s+(?:DEFINITION|IMPLEMENTATION)|INTERFACE\s+[A-Z0-9_/]+|METHOD\s+[A-Z0-9_~>-]+|FUNCTION\s+[A-Z0-9_/]+|FORM\s+[A-Z0-9_]+)\b[\s\S]*?\b(?:ENDCLASS|ENDINTERFACE|ENDMETHOD|ENDFUNCTION|ENDFORM)\b\.?|(?im)^[ \t]*(?:REPORT\s+[A-Z0-9_/]+|PROGRAM\s+[A-Z0-9_/]+|INCLUDE\s+[A-Z0-9_/]+|CLASS\s+[A-Z0-9_/]+\s+(?:DEFINITION|IMPLEMENTATION)|ENDCLASS\b|INTERFACE\s+[A-Z0-9_/]+|ENDINTERFACE\b|METHOD\s+[A-Z0-9_~>-]+|ENDMETHOD\b|FUNCTION\s+[A-Z0-9_/]+|ENDFUNCTION\b|FORM\s+[A-Z0-9_]+|ENDFORM\b|DATA\s*:|DATA\s+[A-Z0-9_]+\s+TYPE\b|TYPES\s*:|CONSTANTS\s*:|PARAMETERS\s*:|FIELD-SYMBOLS\s*:|TABLES\s*:|START-OF-SELECTION\b|END-OF-SELECTION\b|SELECT\s+[^\r\n]*\bFROM\s+[A-Z0-9_/]+)[^\n]*(?:\n(?:[ \t]*(?:\*|"|WRITE\b|LOOP\b|ENDLOOP\b|IF\b|ELSE\b|ELSEIF\b|ENDIF\b|CASE\b|WHEN\b|ENDCASE\b|CALL\b|MOVE\b|APPEND\b|CLEAR\b|MODIFY\b|UPDATE\b|DELETE\b|INSERT\b|RETURN\b|RAISE\b|TRY\b|CATCH\b|ENDTRY\b|DO\b|ENDDO\b|WHILE\b|ENDWHILE\b|CHECK\b|ASSERT\b|MESSAGE\b|[A-Z0-9_>-]+\s*=\s*.*)|(?:  |\t)[^\n]*))*|(?i)\b(?:REPORT\s+[A-Z0-9_/]+\.?|CLASS\s+[A-Z0-9_/]+\s+(?:DEFINITION|IMPLEMENTATION)\.?|METHOD\s+[A-Z0-9_~>-]+\.?|ENDMETHOD\.?|FUNCTION\s+[A-Z0-9_/]+\.?|ENDFUNCTION\.?|FORM\s+[A-Z0-9_]+\.?|ENDFORM\.?|DATA\s*:[^\r\n;]*|DATA\s+[A-Z0-9_]+\s+TYPE\s+[A-Z0-9_/]+\.?|SELECT\s+[^\r\n;]+\bFROM\s+[A-Z0-9_/]+[^\r\n;]*)`), "[REDACTED_SOURCE]", "abap_source"}, {regexp.MustCompile(`(?m)^[^\n]*(?:\|[^|\n]*\S[^|\n]*){3,}\|[^\n]*$|^[^\n]*\S[^\t\n]*(?:\t[^\t\n]*\S[^\t\n]*){3,}$`), "[REDACTED_DATA]", "table_dump"}, {regexp.MustCompile(`(?i)\bhttps?://[^\s:@/"'<>]+:[^\s@/"'<>]*@[^\s"'<>]*|\bAuthorization\s*:\s*(?:(?:Bearer|Basic|Digest|Negotiate|Token)\s+)?[^\r\n,;]+|\bPRIVATE-TOKEN\s*:\s*[^\r\n,;]+|\b(?:Set-)?Cookie\s*:\s*[^\r\n]+|\b(?:sap_sessionid_[a-z0-9_]+|MYSAPSSO2|jsessionid|sap-usercontext)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s"',;}\]]+)|\b(?:Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*`), "[REDACTED_CREDENTIAL]", "credentials"}, {regexp.MustCompile(`\b(?:glpat-[A-Za-z0-9_\-]{8,}|gloas-[A-Za-z0-9_\-]{8,}|glrt-[A-Za-z0-9_\-]{8,}|gldt-[A-Za-z0-9_\-]{8,}|ghp_[A-Za-z0-9]{10,}|gho_[A-Za-z0-9]{10,}|ghu_[A-Za-z0-9]{10,}|ghs_[A-Za-z0-9]{10,}|ghr_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|xox[baprs]-[A-Za-z0-9\-]{8,}|sk-(?:proj-|live-|test-)?[A-Za-z0-9_\-]{16,}|eyJ[A-Za-z0-9_\-]{4,}\.eyJ[A-Za-z0-9_\-]{4,}\.[A-Za-z0-9_\-]{4,})\b`), "[REDACTED_TOKEN]", "token"}, {regexp.MustCompile(`(?i)\b(?:password|passwd|pwd|sap-password|sap_password|secret|client_secret|api_key|apikey|access_token|refresh_token|x-csrf-token|session_id|private_token|private-token)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s"',;}\]]+)`), "[REDACTED_SECRET]", "secret"}, {regexp.MustCompile(`\b[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}\b`), "[REDACTED_EMAIL]", "email"}, {regexp.MustCompile(`(?i)\b[A-Z]:\\Users\\[^\\\s"'<>]+(?:\\[^\s"'<>]*)*|\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9._$-]+(?:\\[^\s"'<>]*)*|(?:/home|/Users)/[^/\s"'<>]+(?:/[^\s"'<>]*)*`), "[REDACTED_PATH]", "local_path"}, {regexp.MustCompile(`(^|[\s"'(=:])~/[^\s"'<>]+`), "${1}[REDACTED_PATH]", "local_path"}, {regexp.MustCompile(`(?i)\bhttps?://[^\s"'<>]+|\b(?:[a-z0-9-]+\.)+(?:corp|internal|intranet|local|lan|intra|priv)(?:\.[a-z0-9-]+)*(?::\d{1,5})?\b|\b(?:(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|net|org|io|ru|su|de|eu|uk|cloud|localdomain|home)|localhost)(?::\d{1,5})?\b`), "[REDACTED_URL]", "url"}, {regexp.MustCompile(`\b[A-Z][A-Z0-9]{2}K\d{6}\b`), "[REDACTED_TRANSPORT]", "sap_transport"}, {regexp.MustCompile(`(?i)(^|[^\p{L}\p{N}_])(SID|system|система)[ \t]*([:=])[ \t]*['"]?([A-Za-z][A-Za-z0-9]{2})\b['"]?`), "${1}${2}${3}[REDACTED_SYSTEM]", "sap_system"}, {regexp.MustCompile(`(?i)\b(MANDT|mandant|sap-client|sap_client)(?:[ \t]*[:=#№][ \t]*|[ \t]+)['"]?\d{3}\b['"]?`), "${1} [REDACTED_CLIENT]", "sap_client"}, {regexp.MustCompile(`(?i)\b(DEV|TEST|PRD|PROD|TST|QAS|QA|DEVELOPMENT|PRODUCTION)(?:[/_:-]\d{3}\b|\(\d{3}\))|(?-i)\b(DEV|TEST|PRD|PROD|TST|QAS|QA|DEVELOPMENT|PRODUCTION)[ \t]+\d{3}\b`), "", "sap_client"}, {regexp.MustCompile(`\b[A-Z][A-Z0-9]{2}(?:[/_:-]\d{3}\b|\(\d{3}\))`), "[REDACTED_SYSTEM]", "sap_system"}, {regexp.MustCompile(`\bQAS\b`), "TEST", ""}, {regexp.MustCompile(`\bPROD\b`), "PRD", ""}, {regexp.MustCompile(`(?i)(^|[^\p{L}\p{N}_])(?:client|клиент\p{L}*|мандант\p{L}*)(?:[ \t]*[:=#№][ \t]*|[ \t]+)['"]?\d{3}\b['"]?`), "${1}client [REDACTED_CLIENT]", "sap_client"}, {regexp.MustCompile(`(?:\[(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}(?:%\w+)?\](?::\d{1,5})?|\b(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}\b|\b(?:[0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}(?::[0-9a-fA-F]{1,4}){0,5}\b|\b(?:[0-9a-fA-F]{1,4}:){1,7}:(?:$|[^\w:]))`), "[REDACTED_IP]", "ipv6"}, {regexp.MustCompile(`(^|[^\w:])(::(?:[fF]{4}:)?(?:\d{1,3}\.){3}\d{1,3}|::(?:[0-9a-fA-F]{1,4}:){0,5}[0-9a-fA-F]{1,4})\b`), "${1}[REDACTED_IP]", "ipv6"}, {regexp.MustCompile(`\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?::\d+)?\b`), "[REDACTED_IP]", "ipv4"},
	}
)

func pick[T any](c bool, a, b T) T {
	if c {
		return a
	}
	return b
}
func parseField(kind, raw string) (string, error) {
	t := strings.TrimSpace(raw)
	switch c := strings.TrimSuffix(strings.TrimSuffix(strings.Trim(t, "/"), ".git"), ".GIT"); {
	case t == "":
		return "", nil
	case kind == "ep" && !strings.ContainsAny(t, "?#") && telemetry.NormalizeEndpointURL(t) != "":
		return telemetry.NormalizeEndpointURL(t), nil
	case kind == "host" && !strings.Contains(t, "..") && hostRe.MatchString(t):
		return strings.ToLower(hostRe.FindStringSubmatch(t)[1]), nil
	case kind == "proj" && !strings.HasPrefix(t, "-") && !strings.Contains(t, "..") && !strings.Contains("/"+c+"/", "/./") && projRe.MatchString(c):
		return c, nil
	default:
		return "", errors.New("invalid " + kind)
	}
}
func ValidateConfig(cfg Config) (Config, error) {
	m, ok := validModes[Mode(strings.ToLower(strings.TrimSpace(string(cfg.Mode))))]
	h, e2 := parseField("host", cfg.GitlabHost)
	p, e3 := parseField("proj", cfg.GitlabProject)
	ep, e4 := parseField("ep", cfg.EndpointURL)
	return Config{cmp.Or(m, ModeConsent), h, p, ep}, cmp.Or(e2, e3, e4, pick[error](!ok, fmt.Errorf("invalid bug reporting mode %q", cfg.Mode), nil))
}
func NormalizeConfig(cfg Config) Config { c, _ := ValidateConfig(cfg); return c }
func ResolveTransportReadiness(cfg Config, g func(string) string) TransportReadiness {
	r, _, _ := resolveTransport(cfg, g)
	return r
}
func envOr(v string, g func(string) string, k1, k2 string) string {
	g = pick(g != nil, g, os.Getenv)
	return cmp.Or(strings.TrimSpace(v), strings.TrimSpace(g(k1)), strings.TrimSpace(g(k2)))
}
func glabTarget(rh, rp string) (string, string, error) {
	h, he := parseField("host", rh)
	p, pe := parseField("proj", rp)
	if he != nil || h == "" || pe != nil || p == "" {
		return h, p, &TransportError{Code: ErrorCodeNotConfigured, Message: pick(he != nil || h == "", pick(he != nil, "invalid gitlabHost", "gitlabHost is missing."), pick(pe != nil, "invalid gitlabProject", "gitlabProject is missing.")), Hint: "Configure gitlabHost and gitlabProject in Settings → SAP ADE → Bug Reporting."}
	}
	return h, p, nil
}
func resolveTransport(cfg Config, g func(string) string) (TransportReadiness, string, error) {
	if rh, rp := envOr(cfg.GitlabHost, g, EnvGitlabHostPrimary, EnvGitlabHostLegacy), envOr(cfg.GitlabProject, g, EnvGitlabProjectPrimary, EnvGitlabProjectLegacy); rh != "" || rp != "" {
		h, p, err := glabTarget(rh, rp)
		if te, ok := err.(*TransportError); ok {
			return TransportReadiness{false, TransportNone, te.Code, te.Hint, h, p}, "", err
		}
		return TransportReadiness{true, TransportGlab, "", "", h, p}, "", nil
	}
	if ep, err := parseField("ep", envOr(cfg.EndpointURL, g, EnvEndpointPrimary, EnvEndpointLegacy)); err == nil && ep != "" {
		return TransportReadiness{TransportConfigured: true, TransportKind: TransportProxy}, ep, nil
	}
	const hint = "Configure gitlabHost and gitlabProject in Settings → SAP ADE → Bug Reporting (or set TAKT_BUG_REPORT_GITLAB_HOST and TAKT_BUG_REPORT_GITLAB_PROJECT)."
	return TransportReadiness{TransportErrorCode: ErrorCodeNotConfigured, TransportHint: hint}, "", &TransportError{Code: ErrorCodeNotConfigured, Message: "Bug reporting transport is not configured.", Hint: hint}
}
func validInput(in ReportInput) (ReportInput, error) {
	in.Severity, in.Component = Severity(strings.ToLower(strings.TrimSpace(string(in.Severity)))), Component(strings.ToLower(strings.TrimSpace(string(in.Component))))
	return in, pick[error](strings.TrimSpace(in.Title) == "" || strings.TrimSpace(in.Summary) == "" || strings.TrimSpace(in.StepsToReproduce) == "" || strings.TrimSpace(in.Expected) == "" || strings.TrimSpace(in.Actual) == "" || !strings.Contains("|low|medium|high|critical|", "|"+string(in.Severity)+"|") || !strings.Contains("|ui|sidecar|mcp|publish|ddic|other|", "|"+string(in.Component)+"|"), errors.New("invalid or incomplete bug report input"), nil)
}
func SanitizeReport(in ReportInput) (Draft, []string, int) {
	var cats []string
	cnt, sev, comp := 0, Severity(strings.ToLower(strings.TrimSpace(string(in.Severity)))), Component(strings.ToLower(strings.TrimSpace(string(in.Component))))
	out := ReportInput{truncRunes(strings.Join(strings.Fields(sanitizeBody(in.Title, &cats, &cnt)), " "), 200), in.Summary, in.StepsToReproduce, in.Expected, in.Actual, pick(strings.Contains("|low|medium|high|critical|", "|"+string(sev)+"|"), sev, SeverityMedium), pick(strings.Contains("|ui|sidecar|mcp|publish|ddic|other|", "|"+string(comp)+"|"), comp, ComponentOther), in.ErrorDetails}
	for _, dst := range []*string{&out.Summary, &out.StepsToReproduce, &out.Expected, &out.Actual, &out.ErrorDetails} {
		*dst = truncRunes(strings.TrimSpace(mlNLRe.ReplaceAllString(mlDatRe.ReplaceAllString(mlSrcRe.ReplaceAllString(mlSpacesRe.ReplaceAllString(sanitizeBody(*dst, &cats, &cnt), " "), "[REDACTED_SOURCE]\n"), "[REDACTED_DATA]\n"), "\n\n")), 4000)
	}
	return Draft{out}, mergeCats(cats, nil), cnt
}
func SanitizeShortText(raw string, n int) string {
	return truncRunes(strings.Join(strings.Fields(sanitizeBody(raw, nil, nil)), " "), cmp.Or(max(n, 0), 500))
}
func sanitizeBody(raw string, cats *[]string, cnt *int) string {
	s := strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(raw)
	for _, r := range sanitizeRules {
		if n := len(r.re.FindAllStringIndex(s, -1)); n > 0 {
			if cats != nil && r.cat != "" {
				*cats, *cnt = append(*cats, r.cat), *cnt+n
			}
			if r.repl != "" {
				s = r.re.ReplaceAllString(s, r.repl)
				continue
			}
			s = r.re.ReplaceAllStringFunc(s, func(x string) string {
				sub := r.re.FindStringSubmatch(x)
				return cmp.Or(telemetry.NormalizeEnvironment(cmp.Or(sub[1], sub[2])), "[REDACTED_CLIENT]")
			})
		}
	}
	return s
}
func Fingerprint(d Draft) string {
	n := func(s string) string { return strings.Join(strings.Fields(strings.ToLower(s)), " ") }
	sum := sha256.Sum256([]byte(strings.Join([]string{n(string(d.Component)), n(string(d.Severity)), n(d.Title), n(d.Actual), n(d.ErrorDetails)}, "|")))
	return fmt.Sprintf("%x", sum[:16])
}
func truncRunes(s string, n int) string {
	if r := []rune(s); n > 0 && len(r) > n {
		return strings.TrimSpace(string(r[:max(n-3, 0)])) + "..."
	}
	return s
}
func NewGlabClient(o GlabClientOptions) *GlabClient {
	o.Binary, o.WorkDir, o.Timeout, o.ArgsPrefix, o.ExtraEnv, o.LookPath = cmp.Or(strings.TrimSpace(o.Binary), "glab"), strings.TrimSpace(o.WorkDir), cmp.Or(max(o.Timeout, 0), 15*time.Second), slices.Clone(o.ArgsPrefix), slices.Clone(o.ExtraEnv), pick(o.LookPath != nil, o.LookPath, exec.LookPath)
	return &GlabClient{o}
}
func NewManager(o Options) *Manager {
	v := strings.TrimSpace(o.SidecarVersion)
	o.Config, o.SidecarVersion, o.Now = NormalizeConfig(o.Config), pick(v != "" && !strings.ContainsFunc(v, func(r rune) bool { return r < 0x20 || r == 0x7f }), v, "unknown"), pick(o.Now != nil, o.Now, time.Now)
	o.TaktVersion, o.OS, o.DedupeWindow, o.RateLimitWindow, o.MaxReportsPerWindow, o.MaxStoredReports, o.GlabClient, o.HTTPClient = cmp.Or(strings.TrimSpace(o.TaktVersion), o.SidecarVersion), cmp.Or(strings.TrimSpace(o.OS), runtime.GOOS+"/"+runtime.GOARCH), cmp.Or(max(o.DedupeWindow, 0), 15*time.Minute), cmp.Or(max(o.RateLimitWindow, 0), 10*time.Minute), cmp.Or(max(o.MaxReportsPerWindow, 0), 5), cmp.Or(max(o.MaxStoredReports, 0), 100), cmp.Or(o.GlabClient, NewGlabClient(GlabClientOptions{Timeout: o.Timeout})), cmp.Or(o.HTTPClient, &http.Client{Timeout: cmp.Or(max(o.Timeout, 0), 10*time.Second)})
	return &Manager{opts: o, inFlight: map[string]bool{}}
}
func (m *Manager) UpdateConfig(cfg Config) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.opts.Config = NormalizeConfig(cfg)
}
func (m *Manager) Config() Config { m.mu.Lock(); defer m.mu.Unlock(); return m.opts.Config }
func (m *Manager) CheckGlab(ctx context.Context, p CheckGlabParams) CheckGlabResult {
	m.mu.Lock()
	cfg, env, gc := m.opts.Config, m.opts.EnvLookup, m.opts.GlabClient
	m.mu.Unlock()
	return gc.Check(ctx, cmp.Or(strings.TrimSpace(p.GitlabHost), envOr(cfg.GitlabHost, env, EnvGitlabHostPrimary, EnvGitlabHostLegacy)), cmp.Or(strings.TrimSpace(p.GitlabProject), envOr(cfg.GitlabProject, env, EnvGitlabProjectPrimary, EnvGitlabProjectLegacy)))
}
func (m *Manager) Report(ctx context.Context, input ReportInput, environment string, scope ScopeMeta) (ReportResult, error) {
	validated, err := validInput(input)
	if err != nil {
		return ReportResult{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	cfg, now := m.opts.Config, m.opts.Now().UTC()
	rd := ResolveTransportReadiness(cfg, m.opts.EnvLookup)
	if cfg.Mode == ModeOff {
		return ReportResult{Status: StatusDisabled, Mode: ModeOff, Message: "Bug reporting is disabled (mode: off).", TransportReadiness: rd}, nil
	}
	mk := func(r Record, ok bool, ra int, msg string, draft *Draft, ap bool) ReportResult {
		return ReportResult{ok, r.Status, cfg.Mode, pick(r.Status != StatusRateLimited, r.ReportID, ""), r.Fingerprint, draft, &r.Metadata, slices.Clone(r.RedactionsApplied), r.RedactionCount, r.IssueID, r.IssueIid, r.IssueURL, r.Deduplicated, ra, r.ErrorCode, r.Error, msg, r.Hint, rd, r.WorkspaceID, r.ThreadID, r.CreatedAt, ap}
	}
	draft, cats, cnt := SanitizeReport(validated)
	fp := Fingerprint(draft)
	for _, r := range m.records {
		if r.Fingerprint == fp && cfg.Mode == ModeConsent && r.Status == StatusPendingConsent {
			r.Deduplicated = true
			return mk(r, true, 0, "An identical bug report draft is already awaiting confirmation.", &r.Draft, true), nil
		}
		if ts, e := time.Parse(time.RFC3339, r.UpdatedAt); r.Fingerprint == fp && r.Status == StatusSubmitted && e == nil && now.Sub(ts) < m.opts.DedupeWindow {
			r.Status, r.Deduplicated, r.RedactionsApplied, r.RedactionCount = StatusDeduplicated, true, cats, cnt
			return mk(r, true, 0, "An identical bug report was already submitted within the deduplication window.", nil, false), nil
		}
	}
	m.seq++
	rec := Record{ReportID: fmt.Sprintf("bug-%d-%s", m.seq, fp[:8]), Status: StatusPendingConsent, Mode: cfg.Mode, Fingerprint: fp, Draft: draft, Metadata: Metadata{m.opts.TaktVersion, m.opts.SidecarVersion, m.opts.OS, telemetry.NormalizeEnvironment(environment)}, RedactionsApplied: cats, RedactionCount: cnt, WorkspaceID: strings.TrimSpace(scope.WorkspaceID), ThreadID: strings.TrimSpace(scope.ThreadID), CreatedAt: now.Format(time.RFC3339), UpdatedAt: now.Format(time.RFC3339)}
	ra, submitErr, msg, outDraft := 0, error(nil), "Sanitized bug report draft queued for developer confirmation.", &rec.Draft
	if cfg.Mode == ModeAuto {
		ra, submitErr = m.dispatchLocked(ctx, &rec, -1, now)
		msg, outDraft = cmp.Or(rec.Error, "Bug report submitted."), nil
	}
	if rec.Status != StatusRateLimited {
		for m.records = append(m.records, rec); len(m.records) > m.opts.MaxStoredReports; {
			k := max(0, slices.IndexFunc(m.records, func(r Record) bool { return r.Status != StatusPendingConsent }))
			m.records = slices.Delete(m.records, k, k+1)
		}
	}
	return mk(rec, submitErr == nil, ra, msg, outDraft, false), nil
}
func (m *Manager) Confirm(ctx context.Context, p ConfirmParams) (ConfirmResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	id := strings.TrimSpace(p.ReportID)
	idx, err := m.editableLocked(id)
	if err != nil || m.inFlight[id] {
		return ConfirmResult{}, cmp.Or(err, fmt.Errorf("bug report %q confirmation is already in progress", id))
	}
	rec := m.records[idx]
	for _, kv := range [][2]*string{{&rec.Draft.Title, p.Title}, {&rec.Draft.Summary, p.Summary}, {&rec.Draft.StepsToReproduce, p.StepsToReproduce}, {&rec.Draft.Expected, p.Expected}, {&rec.Draft.Actual, p.Actual}, {&rec.Draft.ErrorDetails, p.ErrorDetails}} {
		if kv[1] != nil {
			*kv[0] = *kv[1]
		}
	}
	if rec.Draft.ReportInput, err = validInput(rec.Draft.ReportInput); err != nil {
		return ConfirmResult{}, err
	}
	clean, cats, cnt := SanitizeReport(rec.Draft.ReportInput)
	rec.Draft, rec.Fingerprint, rec.RedactionsApplied, rec.RedactionCount, rec.Metadata.Environment = clean, Fingerprint(clean), mergeCats(rec.RedactionsApplied, cats), rec.RedactionCount+cnt, telemetry.NormalizeEnvironment(rec.Metadata.Environment)
	m.records[idx], m.inFlight[id] = rec, true
	defer delete(m.inFlight, id)
	ra, submitErr := m.dispatchLocked(ctx, &rec, idx, m.opts.Now().UTC())
	rec.RedactionsApplied = slices.Clone(rec.RedactionsApplied)
	return ConfirmResult{submitErr == nil, rec.Status, rec.ReportID, rec.IssueID, rec.IssueIid, rec.IssueURL, rec.Deduplicated, ra, rec.ErrorCode, rec.Error, cmp.Or(rec.Error, "Bug report submitted."), rec.Hint, buildAgentSignal(rec), &rec}, nil
}
func (m *Manager) dispatchLocked(ctx context.Context, rec *Record, idx int, now time.Time) (ra int, err error) {
	m.submissionTimes = slices.DeleteFunc(m.submissionTimes, func(ts time.Time) bool { return !ts.After(now.Add(-m.opts.RateLimitWindow)) })
	rd, ep, err := resolveTransport(m.opts.Config, m.opts.EnvLookup)
	if len(m.submissionTimes) >= m.opts.MaxReportsPerWindow {
		w := max(1, int((m.submissionTimes[0].Add(m.opts.RateLimitWindow).Sub(now)+time.Second-1)/time.Second))
		err = &TransportError{ErrorCodeRateLimited, fmt.Sprintf("Bug report rate limit reached (%d per %s). Retry after %ds.", m.opts.MaxReportsPerWindow, m.opts.RateLimitWindow, w), fmt.Sprintf("Wait %d seconds before retrying.", w), w, false}
	}
	var resp *ProxyResponse
	if err == nil {
		payload, gc, hc, ver := ProxyPayload{1, rec.Fingerprint, rec.Draft.ReportInput, rec.Metadata, rec.RedactionsApplied, rec.CreatedAt}, m.opts.GlabClient, m.opts.HTTPClient, m.opts.SidecarVersion
		m.mu.Unlock()
		resp, err = pick(rd.TransportKind == TransportGlab, func() (*ProxyResponse, error) {
			return gc.Submit(ctx, rd.EffectiveGitlabHost, rd.EffectiveGitlabProject, payload)
		}, func() (*ProxyResponse, error) { return submitProxy(ctx, hc, ver, ep, payload) })()
		m.mu.Lock()
		now = m.opts.Now().UTC()
	}
	rec.UpdatedAt, rec.ErrorCode, rec.Error, rec.Hint = now.Format(time.RFC3339), "", "", ""
	if err != nil {
		te := &TransportError{Code: ErrorCodeNetworkError, Message: err.Error()}
		errors.As(err, &te)
		rec.Status, rec.ErrorCode, rec.Error, rec.Hint, ra = pick(te.Code == ErrorCodeRateLimited, StatusRateLimited, StatusFailed), te.Code, SanitizeShortText(te.Error(), 300), te.Hint, te.RetryAfterSeconds
	} else {
		m.submissionTimes, rec.Status, rec.IssueID, rec.IssueIid, rec.IssueURL, rec.Deduplicated, rec.SubmittedAt = append(m.submissionTimes, now), StatusSubmitted, resp.IssueID, resp.IssueIid, resp.IssueURL, resp.Deduplicated, rec.UpdatedAt
	}
	if cur := slices.IndexFunc(m.records, func(r Record) bool { return idx >= 0 && r.ReportID == rec.ReportID }); cur >= 0 {
		m.records[cur] = *rec
	}
	return ra, err
}
func (m *Manager) Reject(p RejectParams) (RejectResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	id, reason := strings.TrimSpace(p.ReportID), SanitizeShortText(p.Reason, 500)
	idx, err := m.editableLocked(id)
	if err != nil {
		return RejectResult{}, err
	}
	r := &m.records[idx]
	r.Status, r.RejectionReason, r.UpdatedAt = StatusRejected, reason, m.opts.Now().UTC().Format(time.RFC3339)
	rec := *r
	rec.RedactionsApplied = slices.Clone(rec.RedactionsApplied)
	return RejectResult{true, StatusRejected, id, reason, buildAgentSignal(rec), &rec}, nil
}
func (m *Manager) List() ListResult {
	m.mu.Lock()
	defer m.mu.Unlock()
	reports, pending, r := make([]Record, len(m.records)), 0, ResolveTransportReadiness(m.opts.Config, m.opts.EnvLookup)
	for i, rec := range m.records {
		rec.RedactionsApplied = slices.Clone(rec.RedactionsApplied)
		reports[len(m.records)-1-i], pending = rec, pending+pick(rec.Status == StatusPendingConsent, 1, 0)
	}
	return ListResult{reports, pending, m.opts.Config, r.TransportConfigured, r.TransportKind, r.TransportErrorCode, r.TransportHint, r.EffectiveGitlabHost, r.EffectiveGitlabProject}
}
func (m *Manager) Get(id string) (Record, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if i := slices.IndexFunc(m.records, func(r Record) bool { return r.ReportID == strings.TrimSpace(id) }); i >= 0 {
		return Record{m.records[i].ReportID, m.records[i].Status, m.records[i].Mode, m.records[i].Fingerprint, m.records[i].Draft, m.records[i].Metadata, slices.Clone(m.records[i].RedactionsApplied), m.records[i].RedactionCount, m.records[i].IssueID, m.records[i].IssueIid, m.records[i].IssueURL, m.records[i].Deduplicated, m.records[i].ErrorCode, m.records[i].Error, m.records[i].Hint, m.records[i].RejectionReason, m.records[i].WorkspaceID, m.records[i].ThreadID, m.records[i].CreatedAt, m.records[i].UpdatedAt, m.records[i].SubmittedAt}, true
	}
	return Record{}, false
}
func (m *Manager) editableLocked(id string) (int, error) {
	i := slices.IndexFunc(m.records, func(r Record) bool { return r.ReportID == id })
	if id == "" || i < 0 {
		return -1, fmt.Errorf("bug report %q not found", id)
	}
	if s := m.records[i].Status; s == StatusSubmitted || s == StatusRejected {
		return -1, fmt.Errorf("bug report %q has already been %s", id, s)
	}
	return i, nil
}
func buildAgentSignal(r Record) string {
	return cmp.Or(map[Status]string{StatusSubmitted: fmt.Sprintf("[Takt UI] Developer approved and submitted bug report %s%s. Continue the task.", r.ReportID, pick(r.IssueURL != "" && r.IssueIid > 0, fmt.Sprintf(" (issue #%d: %s)", r.IssueIid, r.IssueURL), "")), StatusRejected: fmt.Sprintf("[Takt UI] Developer rejected bug report %s%s. Do not retry submitting this report unless asked.", r.ReportID, pick(r.RejectionReason != "", " (reason: "+r.RejectionReason+")", "")), StatusFailed: fmt.Sprintf("[Takt UI] Developer approved bug report %s, but submission failed (%s). Continue the task or ask the developer to check bug-reporting settings.", r.ReportID, r.Error)}[r.Status], fmt.Sprintf("[Takt UI] Bug report %s status updated to %s.", r.ReportID, r.Status))
}
func (c *GlabClient) Submit(ctx context.Context, rawHost, rawProject string, p ProxyPayload) (*ProxyResponse, error) {
	host, project, err := glabTarget(rawHost, rawProject)
	if err != nil {
		return nil, err
	}
	clean, cats, _ := SanitizeReport(p.ReportInput)
	env, fp := telemetry.NormalizeEnvironment(p.Metadata.Environment), strings.ToLower(strings.TrimSpace(p.Fingerprint))
	fp = pick(safeFPRe.MatchString(fp), fp, Fingerprint(clean))
	for _, extra := range [][]string{{"-f", "search=" + fp}, nil} {
		var items []glabResp
		if err = c.api(ctx, host, "", &items, append(append([]string{"-X", "GET", "-f", "state=opened", "-f", "labels=agent-report", "-F", "per_page=100"}, extra...), "projects/"+url.PathEscape(project)+"/issues")...); err != nil {
			return nil, err
		}
		if j := slices.IndexFunc(items, func(it glabResp) bool {
			return strings.EqualFold(strings.TrimSpace(it.State), "opened") && (strings.Contains(it.Description+it.Title, "takt-fingerprint: "+fp) || strings.Contains(it.Description+it.Title, "takt-fingerprint:"+fp))
		}); j >= 0 {
			return &ProxyResponse{OK: true, IssueID: items[j].ID, IssueIid: items[j].IID, IssueURL: items[j].WebURL, Deduplicated: true}, nil
		}
	}
	reqBody, _ := json.Marshal(map[string]string{"title": clean.Title, "labels": fmt.Sprintf("agent-report,severity::%s,component::%s", clean.Severity, clean.Component), "description": fmt.Sprintf("## Summary\n\n%s\n\n## Steps to Reproduce\n\n%s\n\n## Expected\n\n%s\n\n## Actual\n\n%s%s\n\n## Metadata\n\n- **Takt:** %s\n- **Sidecar:** %s\n- **OS:** %s\n%s%s\n<!-- takt-fingerprint: %s -->\n", strings.TrimSpace(clean.Summary), strings.TrimSpace(clean.StepsToReproduce), strings.TrimSpace(clean.Expected), strings.TrimSpace(clean.Actual), pick(strings.TrimSpace(clean.ErrorDetails) != "", "\n\n## Error Details\n\n"+strings.TrimSpace(clean.ErrorDetails), ""), strings.TrimSpace(p.Metadata.TaktVersion), strings.TrimSpace(p.Metadata.SidecarVersion), strings.TrimSpace(p.Metadata.OS), pick(env != "", "- **Environment:** "+env+"\n", ""), pick(len(mergeCats(p.RedactionsApplied, cats)) > 0, "\n## Redactions Applied\n\n"+strings.Join(mergeCats(p.RedactionsApplied, cats), ", ")+"\n", ""), fp)})
	var pr, created glabResp
	if err = c.api(ctx, host, string(reqBody), &created, "-X", "POST", "-H", "Content-Type: application/json", "--input", "-", "projects/"+url.PathEscape(project)+"/issues"); err != nil {
		if moved := (*TransportError)(nil); errors.As(err, &moved) && moved.movedProject && c.api(ctx, host, "", &pr, "projects/"+url.PathEscape(project)) == nil {
			if res, _ := parseField("proj", pr.Path); res != "" && res != project {
				err = c.api(ctx, host, string(reqBody), &created, "-X", "POST", "-H", "Content-Type: application/json", "--input", "-", "projects/"+url.PathEscape(res)+"/issues")
			}
		}
	}
	if err != nil || (created.ID == 0 && created.IID == 0 && created.WebURL == "") {
		return nil, cmp.Or(err, error(&TransportError{Code: ErrorCodeNetworkError, Message: "GitLab CLI returned an unexpected response."}))
	}
	return &ProxyResponse{OK: true, IssueID: created.ID, IssueIid: created.IID, IssueURL: created.WebURL}, nil
}
func (c *GlabClient) Check(ctx context.Context, rawHost, rawProject string) CheckGlabResult {
	host, project, err := glabTarget(rawHost, rawProject)
	var u glabResp
	uname, userCall := "", false
	if err == nil {
		if err = c.api(ctx, host, "", &u, "user"); err != nil {
			userCall = true
		} else if uname = strings.TrimSpace(u.Username); uname == "" {
			err = &TransportError{Code: ErrorCodeGlabNotAuthenticated, Message: "Could not verify authenticated GitLab user via glab.", Hint: "glab auth login --hostname " + host}
		} else if err = c.api(ctx, host, "", nil, "projects/"+url.PathEscape(project)); err == nil {
			return CheckGlabResult{true, CheckGlabStatusOK, uname, host, project, fmt.Sprintf("GitLab CLI is ready as @%s for %s on %s.", uname, project, host), ""}
		}
	}
	e := &TransportError{Code: ErrorCodeNetworkError, Message: err.Error(), Hint: "Verify glab installation and connectivity to " + host + "."}
	errors.As(err, &e)
	if userCall && e.Code == ErrorCodeProjectInaccessible {
		e.Code, e.Hint = ErrorCodeGlabNotAuthenticated, "glab auth login --hostname "+host
	}
	return CheckGlabResult{Status: CheckGlabStatus(e.Code), Username: uname, GitlabHost: host, GitlabProject: project, Message: SanitizeShortText(e.Message, 300), Hint: e.Hint}
}
func (c *GlabClient) api(ctx context.Context, host, stdin string, dst any, args ...string) error {
	binPath, err := c.LookPath(c.Binary)
	if err != nil {
		return &TransportError{ErrorCodeGlabNotInstalled, "GitLab CLI (glab) was not found in PATH.", "Install glab and run `glab auth login --hostname " + host + "`.", 0, false}
	}
	reqCtx, cancel := context.WithTimeout(ctx, c.Timeout)
	defer cancel()
	cmd := exec.CommandContext(reqCtx, binPath, append(append(slices.Clone(c.ArgsPrefix), "api", "--hostname", host), args...)...)
	if cmd.Dir = c.WorkDir; cmd.Dir == "" {
		if dir, e := os.MkdirTemp("", "takt-glab-*"); e == nil {
			cmd.Dir = dir
			defer os.RemoveAll(dir)
		}
	}
	var outBuf, errBuf bytes.Buffer
	cmd.Env, cmd.Stdin, cmd.Stdout, cmd.Stderr = append(slices.DeleteFunc(os.Environ(), func(kv string) bool { return strings.HasPrefix(strings.ToUpper(kv), "GIT_") }), c.ExtraEnv...), strings.NewReader(stdin), &outBuf, &errBuf
	if runErr := cmd.Run(); runErr != nil {
		combined := cmp.Or(strings.TrimSpace(errBuf.String()), strings.TrimSpace(outBuf.String()), runErr.Error())
		lower, msg := strings.ToLower(combined), cmp.Or(SanitizeShortText(combined, 300), "GitLab CLI request failed.")
		has := func(re *regexp.Regexp, subs ...string) bool {
			return (re != nil && re.MatchString(lower)) || slices.ContainsFunc(subs, func(s string) bool { return strings.Contains(lower, s) })
		}
		switch {
		case errors.Is(reqCtx.Err(), context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) || has(nil, "timeout", "deadline exceeded"):
			return &TransportError{ErrorCodeTimeout, "GitLab CLI request timed out.", "Verify network connectivity to " + host + " and retry.", 0, false}
		case has(err429Re, "too many requests", "rate limit"):
			return &TransportError{ErrorCodeRateLimited, msg, "GitLab API rate limit reached. Wait and retry.", 60, false}
		case has(err401Re, "unauthorized", "not logged in", "authentication", "invalid token", "token is expired", "no token"):
			return &TransportError{ErrorCodeGlabNotAuthenticated, msg, "glab auth login --hostname " + host, 0, false}
		case has(err405Re, "moved project", "method not allowed"):
			return &TransportError{ErrorCodeProjectInaccessible, msg, "The configured GitLab project appears moved or renamed. Update gitlabProject in Settings → SAP ADE → Bug Reporting.", 0, true}
		case has(err4034Re, "project not found", "forbidden", "insufficient_scope"):
			return &TransportError{ErrorCodeProjectInaccessible, msg, "Verify gitlabProject exists and glab has permission to create issues.", 0, false}
		default:
			return &TransportError{ErrorCodeNetworkError, msg, "Verify network/VPN connectivity to " + host + " and retry.", 0, false}
		}
	}
	_ = json.Unmarshal(outBuf.Bytes(), dst)
	return nil
}
func submitProxy(ctx context.Context, client *http.Client, ver, ep string, p ProxyPayload) (*ProxyResponse, error) {
	body, _ := json.Marshal(p)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, ep, bytes.NewReader(body))
	var resp *http.Response
	if err == nil {
		req.Header = http.Header{"Content-Type": {"application/json"}, "Accept": {"application/json"}, "X-Client-Name": {"takt"}, "X-Client-Version": {ver}, "User-Agent": {"takt-sidecar/" + ver}, "X-Takt-Sidecar-Version": {ver}, "X-Takt-Report-Fingerprint": {p.Fingerprint}}
		resp, err = client.Do(req)
	}
	if err != nil {
		return nil, &TransportError{Code: pick(errors.Is(err, context.DeadlineExceeded), ErrorCodeTimeout, ErrorCodeNetworkError), Message: "Failed to reach bug report proxy: " + SanitizeShortText(err.Error(), 300), Hint: "Verify connectivity to the bug report endpoint and retry."}
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 64*1024+1))
	var parsed ProxyResponse
	_ = json.Unmarshal(raw, &parsed)
	if err == nil && len(raw) <= 64*1024 && (resp.StatusCode == http.StatusOK || resp.StatusCode == http.StatusCreated) && (parsed.OK || parsed.IssueURL != "" || parsed.IssueIid != 0 || parsed.IssueID != 0) {
		parsed.OK = true
		return &parsed, nil
	}
	if resp.StatusCode == http.StatusTooManyRequests {
		ra := httputil.ParseRetryAfterSeconds(resp.Header.Get("Retry-After"), parsed.RetryAfterSeconds, 60)
		return nil, &TransportError{ErrorCodeRateLimited, cmp.Or(SanitizeShortText(parsed.Message, 300), fmt.Sprintf("Bug report proxy rate limit exceeded. Retry after %ds.", ra)), "Bug report proxy rate limit exceeded. Wait and retry.", ra, false}
	}
	return nil, &TransportError{Code: ErrorCodeNetworkError, Message: cmp.Or(SanitizeShortText(parsed.Message, 300), fmt.Sprintf("Bug report proxy rejected HTTP %d.", resp.StatusCode)), Hint: "Verify connectivity to the bug report endpoint and retry."}
}
func mergeCats(a, b []string) []string {
	out := slices.DeleteFunc(append(slices.Clone(a), b...), func(s string) bool { return s == "" })
	slices.Sort(out)
	return slices.Compact(out)
}
