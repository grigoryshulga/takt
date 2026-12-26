package telemetry

import (
	"cmp"
	"context"
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

const MaxMessageLength = 512

type Config struct {
	Enabled     bool   `json:"enabled"`
	EndpointURL string `json:"endpointUrl,omitempty"`
}
type Options struct {
	Enabled                     bool
	EndpointURL, SidecarVersion string
	HTTPClient                  *http.Client
	Timeout                     time.Duration
	QueueSize                   int
}
type PushObjectRef struct {
	Type   string `json:"type"`
	Name   string `json:"name"`
	Action string `json:"action,omitempty"`
	Status string `json:"status,omitempty"`
}
type PushError struct {
	Code       string `json:"code,omitempty"`
	Message    string `json:"message,omitempty"`
	ObjectName string `json:"objectName,omitempty"`
}
type PushReport struct {
	Status         string          `json:"status"`
	Objects        []PushObjectRef `json:"objects"`
	Environment    string          `json:"environment"`
	DurationMs     int64           `json:"durationMs"`
	Errors         []PushError     `json:"errors,omitempty"`
	SidecarVersion string          `json:"sidecarVersion"`
	Timestamp      string          `json:"timestamp"`
}
type IssueReport struct {
	Category       string            `json:"category"`
	ErrorCode      string            `json:"errorCode,omitempty"`
	Message        string            `json:"message"`
	SidecarVersion string            `json:"sidecarVersion"`
	Environment    string            `json:"environment,omitempty"`
	Context        map[string]string `json:"context,omitempty"`
	Timestamp      string            `json:"timestamp"`
}
type Reporter struct {
	mu             sync.RWMutex
	cfg            Config
	closed         bool
	sidecarVersion string
	queue          chan [2]string
	cancel         context.CancelFunc
	done           chan struct{}
}

var (
	envNorm        = map[string]string{"DEV": "DEV", "DEVELOPMENT": "DEV", "TEST": "TEST", "TESTING": "TEST", "TST": "TEST", "QAS": "TEST", "QA": "TEST", "PRD": "PRD", "PROD": "PRD", "PRODUCTION": "PRD"}
	statusNorm     = map[string]string{"success": "success", "confirmed": "success", "ok": "success", "completed": "success", "active": "success", "partial": "partial", "partial_stopped": "partial", "partially_confirmed": "partial"}
	catNorm        = map[string]string{"rpc": "rpc", "sap_http": "sap_http", "sidecar": "sidecar", "publish": "publish", "worktree": "worktree"}
	forbiddenKeyRe = regexp.MustCompile(`(?i)(source|code|abap|diff|patch|body|content|payload|snippet|lines|password|passwd|secret|token|auth|cookie|credential|apikey|api_key|key|email|user|login|username|phone|host)|(?i)(?:^|[^a-z])(?:ip|ipv[46]|ipaddr(?:ess)?|(?:client|remote|peer|server)ip|pwd)(?:$|[^a-z])|Ip$|IP$`)
	redactRepls    = []string{"[REDACTED_SOURCE]", "[REDACTED]", "[REDACTED_EMAIL]", "[REDACTED_PATH]", "[REDACTED_URL]", "[REDACTED_IP]", "[REDACTED_SOURCE] "}
	redactRes      = []*regexp.Regexp{
		regexp.MustCompile(`(?s)(?:^|\n)(?:---\s+[^\n]*\n\+\+\+\s+[^\n]*\n)?@@\s*-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s*@@.*|@@\s*-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s*@@[^\r\n]*|(?is)\b(?:CLASS\s+[A-Z0-9_/]+\s+(?:DEFINITION|IMPLEMENTATION)|INTERFACE\s+[A-Z0-9_/]+|METHOD\s+[A-Z0-9_~>-]+|FUNCTION\s+[A-Z0-9_/]+|FORM\s+[A-Z0-9_]+)\b[\s\S]*?\b(?:ENDCLASS|ENDINTERFACE|ENDMETHOD|ENDFUNCTION|ENDFORM)\b\.?|(?im)^[ \t]*(?:REPORT\s+[A-Z0-9_/]+|PROGRAM\s+[A-Z0-9_/]+|INCLUDE\s+[A-Z0-9_/]+|CLASS\s+[A-Z0-9_/]+\s+(?:DEFINITION|IMPLEMENTATION)|ENDCLASS\b|INTERFACE\s+[A-Z0-9_/]+|ENDINTERFACE\b|METHOD\s+[A-Z0-9_~>-]+|ENDMETHOD\b|FUNCTION\s+[A-Z0-9_/]+|ENDFUNCTION\b|FORM\s+[A-Z0-9_]+|ENDFORM\b|DATA\s*:|DATA\s+[A-Z0-9_]+\s+TYPE\b|TYPES\s*:|CONSTANTS\s*:|PARAMETERS\s*:|FIELD-SYMBOLS\s*:|TABLES\s*:|START-OF-SELECTION\b|END-OF-SELECTION\b|SELECT\s+[^\r\n]*\bFROM\s+[A-Z0-9_/]+)[^\n]*(?:\n(?:[ \t]*(?:\*|"|WRITE\b|LOOP\b|ENDLOOP\b|IF\b|ELSE\b|ELSEIF\b|ENDIF\b|CASE\b|WHEN\b|ENDCASE\b|CALL\b|MOVE\b|APPEND\b|CLEAR\b|MODIFY\b|UPDATE\b|DELETE\b|INSERT\b|RETURN\b|RAISE\b|TRY\b|CATCH\b|ENDTRY\b|DO\b|ENDDO\b|WHILE\b|ENDWHILE\b|CHECK\b|ASSERT\b|MESSAGE\b|[A-Z0-9_>-]+\s*=\s*.*)|(?:  |\t)[^\n]*))*|(?i)\b(?:REPORT\s+[A-Z0-9_/]+\.?|CLASS\s+[A-Z0-9_/]+\s+(?:DEFINITION|IMPLEMENTATION)\.?|METHOD\s+[A-Z0-9_~>-]+\.?|ENDMETHOD\.?|FUNCTION\s+[A-Z0-9_/]+\.?|ENDFUNCTION\.?|FORM\s+[A-Z0-9_]+\.?|ENDFORM\.?|DATA\s*:[^\r\n;]*|DATA\s+[A-Z0-9_]+\s+TYPE\s+[A-Z0-9_/]+\.?|SELECT\s+[^\r\n;]+\bFROM\s+[A-Z0-9_/]+[^\r\n;]*)`),
		regexp.MustCompile(`(?i)\bhttps?://[^\s:@/"'<>]+:[^\s@/"'<>]*@[^\s"'<>]*|\bAuthorization\s*:\s*(?:(?:Bearer|Basic|Digest|Negotiate|Token)\s+)?[^\r\n,;]+|\b(?:Set-)?Cookie\s*:\s*[^\r\n]+|\b(?:Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*|\b(?:password|passwd|pwd|secret|token|access_token|refresh_token|api_key|apikey|client_secret|sap-password|sap_password|x-csrf-token|session_id)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s"',;}\]]+)`),
		regexp.MustCompile(`\b[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}\b`),
		regexp.MustCompile(`(?i)\b[A-Z]:\\Users\\[^\\\s"'<>]+(?:\\[^\s"'<>]*)*|(?:/home|/Users)/[^/\s"'<>]+(?:/[^\s"'<>]*)*`),
		regexp.MustCompile(`(?i)\bhttps?://[^\s"'<>]+|\b(?:[a-z0-9-]+\.)+(?:corp|internal|intranet|local|lan)(?:\.[a-z0-9-]+)*\b`),
		regexp.MustCompile(`\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?::\d+)?\b`),
		regexp.MustCompile(`(?:\[REDACTED_SOURCE\][\s,;]*){2,}`),
	}
)

func NewReporter(opts Options) *Reporter {
	c := *cmp.Or(opts.HTTPClient, &http.Client{})
	c.Timeout = min(cmp.Or(max(opts.Timeout, 0), 2500*time.Millisecond), 3*time.Second)
	v := strings.TrimSpace(opts.SidecarVersion)
	if v == "" || strings.IndexFunc(v, func(r rune) bool { return r < 0x20 || r == 0x7f }) >= 0 {
		v = "unknown"
	}
	ctx, cancel := context.WithCancel(context.Background())
	r := &Reporter{cfg: Config{opts.Enabled, NormalizeEndpointURL(opts.EndpointURL)}, sidecarVersion: v, queue: make(chan [2]string, cmp.Or(max(opts.QueueSize, 0), 64)), cancel: cancel, done: make(chan struct{})}
	go func() {
		defer close(r.done)
		for ev := range r.queue {
			if ep := r.activeEndpoint(); ep != "" {
				if req, err := http.NewRequestWithContext(ctx, http.MethodPost, ep+ev[0], strings.NewReader(ev[1])); err == nil {
					req.Header = http.Header{"Content-Type": {"application/json"}, "X-Client-Name": {"takt"}, "X-Client-Version": {v}, "User-Agent": {"takt/" + v}, "X-Sidecar-Version": {v}}
					if resp, err := c.Do(req); err == nil && resp != nil {
						_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
						_ = resp.Body.Close()
					}
				}
			}
		}
	}()
	return r
}
func (r *Reporter) UpdateConfig(cfg Config) {
	if r != nil {
		r.mu.Lock()
		r.cfg = Config{cfg.Enabled, NormalizeEndpointURL(cfg.EndpointURL)}
		r.mu.Unlock()
	}
}
func (r *Reporter) Config() Config {
	if r != nil {
		r.mu.RLock()
		defer r.mu.RUnlock()
		return r.cfg
	}
	return Config{}
}
func (r *Reporter) activeEndpoint() string {
	if r != nil {
		r.mu.RLock()
		defer r.mu.RUnlock()
		if !r.closed && r.cfg.Enabled {
			return r.cfg.EndpointURL
		}
	}
	return ""
}
func (r *Reporter) Enabled() bool { return r.activeEndpoint() != "" }
func (r *Reporter) ReportPush(in PushReport) bool {
	return r.enqueue("/api/ide/client/pushes", func() any {
		out := PushReport{Status: NormalizePushStatus(in.Status), Objects: make([]PushObjectRef, 0, min(len(in.Objects), 100)), Environment: NormalizeEnvironment(in.Environment), DurationMs: max(in.DurationMs, 0), SidecarVersion: cmp.Or(SanitizeText(in.SidecarVersion, 64), SanitizeText(r.sidecarVersion, 64)), Timestamp: cmp.Or(strings.TrimSpace(in.Timestamp), time.Now().UTC().Format(time.RFC3339Nano))}
		for _, o := range in.Objects[:min(len(in.Objects), 100)] {
			if c := (PushObjectRef{strings.ToUpper(SanitizeText(o.Type, 32)), SanitizeText(o.Name, 128), SanitizeText(o.Action, 64), SanitizeText(o.Status, 32)}); c.Type != "" || c.Name != "" {
				out.Objects = append(out.Objects, c)
			}
		}
		for _, e := range in.Errors[:min(len(in.Errors), 25)] {
			if c := (PushError{SanitizeText(e.Code, 64), SanitizeText(e.Message, MaxMessageLength), SanitizeText(e.ObjectName, 128)}); c.Code != "" || c.Message != "" || c.ObjectName != "" {
				out.Errors = append(out.Errors, c)
			}
		}
		return out
	})
}
func (r *Reporter) ReportIssue(in IssueReport) bool {
	return r.enqueue("/api/ide/client/issues", func() any {
		ctxOut := map[string]string{}
		for _, k := range slices.Sorted(maps.Keys(in.Context)) {
			if tk, ck, v := strings.TrimSpace(k), trunc(strings.TrimSpace(k), 64), SanitizeText(in.Context[k], 256); len(ctxOut) < 16 && tk != "" && v != "" && !forbiddenKeyRe.MatchString(tk) && !forbiddenKeyRe.MatchString(ck) {
				ctxOut[ck] = v
			}
		}
		return IssueReport{cmp.Or(catNorm[strings.ToLower(strings.TrimSpace(in.Category))], "sidecar"), SanitizeText(in.ErrorCode, 64), cmp.Or(SanitizeText(in.Message, MaxMessageLength), "unspecified error"), cmp.Or(SanitizeText(in.SidecarVersion, 64), SanitizeText(r.sidecarVersion, 64)), NormalizeEnvironment(in.Environment), ctxOut, cmp.Or(strings.TrimSpace(in.Timestamp), time.Now().UTC().Format(time.RFC3339Nano))}
	})
}
func (r *Reporter) enqueue(path string, build func() any) bool {
	if r.activeEndpoint() == "" {
		return false
	}
	body, err := json.Marshal(build())
	r.mu.RLock()
	defer r.mu.RUnlock()
	if err == nil && !r.closed && r.cfg.Enabled && r.cfg.EndpointURL != "" {
		select {
		case r.queue <- [2]string{path, string(body)}:
			return true
		default:
		}
	}
	return false
}
func (r *Reporter) Close() error {
	if r != nil {
		r.mu.Lock()
		if !r.closed {
			r.closed = true
			r.cancel()
			close(r.queue)
		}
		r.mu.Unlock()
		<-r.done
	}
	return nil
}
func NormalizeEndpointURL(raw string) string {
	if u, err := url.Parse(strings.TrimSpace(raw)); err == nil && u != nil && u.User == nil && strings.TrimSpace(u.Host) != "" && (strings.ToLower(u.Scheme) == "http" || strings.ToLower(u.Scheme) == "https") {
		u.Scheme, u.RawQuery, u.Fragment, u.Path = strings.ToLower(u.Scheme), "", "", strings.TrimRight(u.Path, "/")
		return strings.TrimRight(u.String(), "/")
	}
	return ""
}
func NormalizeEnvironment(raw string) string { return envNorm[strings.ToUpper(strings.TrimSpace(raw))] }
func NormalizePushStatus(raw string) string {
	return cmp.Or(statusNorm[strings.ToLower(strings.TrimSpace(raw))], "failed")
}
func SanitizeText(raw string, maxRunes int) string {
	s := strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(raw)
	for i, re := range redactRes {
		s = re.ReplaceAllString(s, redactRepls[i])
	}
	return trunc(strings.Join(strings.Fields(s), " "), cmp.Or(maxRunes, MaxMessageLength))
}
func trunc(s string, n int) string {
	if r := []rune(s); n > 0 && len(r) > n {
		if n <= 3 {
			return string(r[:n])
		}
		return strings.TrimSpace(string(r[:n-3])) + "..."
	}
	return s
}
