package sap

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/telemetry"
)

const (
	catalogTTL                 = 60 * time.Second
	catalogMaxEntries          = 32
	catalogHTTPTimeout         = 5 * time.Second
	PushOutcomeAPIPath         = "/api/ide/client/pushes"
	MaxPushOutcomeObjects      = 30
	DefaultPushReportTimeout   = 2500 * time.Millisecond
	MaxPushReportTimeout       = 10 * time.Second
	maxPushReportResponseBytes = 64 << 10
	PushResultCompleted        = "completed"
	PushResultPartial          = "partial"
	PushResultFailed           = "failed"
	PushResultNotSent          = "not_sent"
	PushResultCancelled        = "cancelled"
	PushObjectCompleted        = "completed"
	PushObjectSkipped          = "skipped"
	PushObjectFailed           = "failed"
)

var (
	systemNamePattern           = regexp.MustCompile(`^[a-zA-Z0-9_-]+$`)
	catalogSystemIDPattern      = regexp.MustCompile(`^[\w-]+$`)
	catalogClientPattern        = regexp.MustCompile(`^\d{3}$`)
	defaultPushReportHTTPClient = newNoRedirectHTTPClient(0)
	inMemoryCallSeq             atomic.Uint64
	pushOutcomeResults          = map[string]string{
		PushResultCompleted: PushResultCompleted, "success": PushResultCompleted, "confirmed": PushResultCompleted, "ok": PushResultCompleted, "merged": PushResultCompleted, "succeeded": PushResultCompleted, "active": PushResultCompleted,
		PushResultPartial: PushResultPartial, "partial_stopped": PushResultPartial, "partially_confirmed": PushResultPartial, "needs_attention": PushResultPartial, "reopened_partial": PushResultPartial,
		PushResultNotSent: PushResultNotSent, "not-sent": PushResultNotSent, "unchanged": PushResultNotSent, "skipped": PushResultNotSent, "dismissed": PushResultNotSent,
		PushResultCancelled: PushResultCancelled, "canceled": PushResultCancelled,
	}
	pushObjectStatuses = map[string]string{
		PushObjectCompleted: PushObjectCompleted, "success": PushObjectCompleted, "confirmed": PushObjectCompleted, "ok": PushObjectCompleted, "succeeded": PushObjectCompleted, "recorded": PushObjectCompleted, "active": PushObjectCompleted,
		PushObjectSkipped: PushObjectSkipped, "unchanged": PushObjectSkipped, "not_sent": PushObjectSkipped, "not-sent": PushObjectSkipped, "dismissed": PushObjectSkipped, "cancelled": PushObjectSkipped, "canceled": PushObjectSkipped, "remaining": PushObjectSkipped, "pending": PushObjectSkipped,
	}
	getToolIndex = sync.OnceValue(func() map[string]*toolSpec {
		specs := getToolCatalog()
		idx := make(map[string]*toolSpec, len(specs))
		for _, spec := range specs {
			idx[spec.tool.Name] = spec
		}
		return idx
	})
	getInMemoryCatalog = sync.OnceValue(func() []InMemoryToolDef {
		specs := getToolCatalog()
		out := make([]InMemoryToolDef, 0, len(specs))
		for _, spec := range specs {
			var schemaMap, annMap map[string]any
			if spec.tool.InputSchema != nil {
				if raw, err := json.Marshal(spec.tool.InputSchema); err == nil {
					_ = json.Unmarshal(raw, &schemaMap)
				}
			}
			if a := spec.tool.Annotations; a != nil {
				annMap = map[string]any{"readOnlyHint": a.ReadOnlyHint, "idempotentHint": a.IdempotentHint}
				setIf(annMap, a.DestructiveHint != nil, "destructiveHint", a.DestructiveHint != nil && *a.DestructiveHint)
				setIf(annMap, a.OpenWorldHint != nil, "openWorldHint", a.OpenWorldHint != nil && *a.OpenWorldHint)
			}
			out = append(out, InMemoryToolDef{spec.tool.Name, spec.tool.Description, schemaMap, annMap, spec.mutation})
		}
		return out
	})
)

type (
	Config struct {
		BaseURL, System, User, Password, UserFile, PasswordFile              string
		WriteEnabled                                                         bool
		Timeout, RepositoryTextBudget, ReadbackRetryDelay, Retry503BaseDelay time.Duration
		AllowedNamespaces                                                    map[string]bool
		Max503Retries                                                        int
		Logger                                                               *Logger
	}
	InMemoryToolDef struct {
		Name        string         `json:"name"`
		Description string         `json:"description,omitempty"`
		InputSchema map[string]any `json:"inputSchema,omitempty"`
		Annotations map[string]any `json:"annotations,omitempty"`
		Mutation    bool           `json:"-"`
	}
	CatalogSystem struct {
		ID     string `json:"id"`
		Client string `json:"client"`
		Label  string `json:"label"`
	}
	CatalogCache struct {
		mu                    sync.Mutex
		generation, globalGen uint64
		entries               map[string]ttlEntry[[]CatalogSystem]
		order                 []string
		gen                   map[string]uint64
		inFlight              map[string]*inflightCall[[]CatalogSystem]
		client                *http.Client
		now                   func() time.Time
	}
	PushOutcomeObject struct {
		Kind       string `json:"kind"`
		Name       string `json:"name"`
		Part       string `json:"part,omitempty"`
		Status     string `json:"status"`
		Write      string `json:"write,omitempty"`
		Syntax     string `json:"syntax,omitempty"`
		Activation string `json:"activation,omitempty"`
		Message    string `json:"message,omitempty"`
	}
	PushOutcomeRequest struct {
		Result    string              `json:"result"`
		Reason    string              `json:"reason,omitempty"`
		RequestID string              `json:"requestId,omitempty"`
		Objects   []PushOutcomeObject `json:"objects"`
	}
	PushReportAccepted struct {
		ID string `json:"id"`
	}
	PushReportTarget struct {
		BaseURL, System, User, Password, BearerToken, ClientVersion string
		UseSAPUserHeader                                            bool
		Timeout                                                     time.Duration
		HTTPClient                                                  *http.Client
	}
)

func (c Config) LogSecrets() []string {
	return buildAuthSecrets(c.User, c.Password, "", c.UserFile, c.PasswordFile)
}
func LoadConfig() (Config, error)                                       { return loadConfig(os.LookupEnv) }
func LoadConfigFrom(lookup func(string) (string, bool)) (Config, error) { return loadConfig(lookup) }
func loadConfig(env func(string) (string, bool)) (Config, error) {
	var c Config
	get := func(k string) string { v, _ := env(k); return v }
	baseRaw, sys := get("SAP_BASE_URL"), get("SAP_SYSTEM")
	if baseRaw == "" || sys == "" {
		return c, fmt.Errorf("SAP_BASE_URL and SAP_SYSTEM are required")
	}
	u, err := url.Parse(baseRaw)
	if err != nil || u.Host == "" {
		return c, fmt.Errorf("Invalid SAP_BASE_URL")
	}
	if u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1" || u.Hostname() == "::1")) {
		return c, fmt.Errorf("SAP_BASE_URL requires HTTPS (HTTP is allowed only on loopback)")
	}
	if u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || strings.Contains(baseRaw, "#") {
		return c, fmt.Errorf("SAP_BASE_URL must not contain credentials, a query or a fragment")
	}
	if !systemNamePattern.MatchString(sys) {
		return c, fmt.Errorf("Invalid SAP_SYSTEM")
	}
	if v, ok := env("SAP_WRITE_ENABLED"); ok && v != "true" && v != "false" {
		return c, fmt.Errorf("SAP_WRITE_ENABLED must be true or false")
	}
	timeout := 30000
	if v, ok := env("SAP_TIMEOUT_MS"); ok {
		if timeout, err = strconv.Atoi(v); err != nil {
			return c, fmt.Errorf("SAP_TIMEOUT_MS must be an integer between 100 and 300000")
		}
	}
	if timeout < 100 || timeout > 300000 {
		return c, fmt.Errorf("SAP_TIMEOUT_MS must be an integer between 100 and 300000")
	}
	namespaces := map[string]bool{}
	if list := strings.TrimSpace(get("SAP_ALLOWED_NAMESPACES")); list != "" {
		for item := range strings.SplitSeq(list, ",") {
			if name := strings.TrimSpace(item); !namespaceName.MatchString(name) {
				return c, fmt.Errorf("SAP_ALLOWED_NAMESPACES must be a comma-separated list of /NAMESPACE/ prefixes")
			} else {
				namespaces[strings.ToUpper(name)] = true
			}
		}
	}
	cred := func(name string) (string, string, error) {
		val, direct := env(name)
		file, fromFile := env(name + "_FILE")
		if direct && fromFile {
			return "", "", fmt.Errorf("Set either %s or %s_FILE", name, name)
		}
		if fromFile && file != "" {
			b, err := os.ReadFile(file)
			if err != nil {
				return "", "", fmt.Errorf("Cannot read %s_FILE", name)
			}
			val = strings.TrimSuffix(strings.TrimSuffix(string(b), "\r\n"), "\n")
		}
		if val == "" || strings.ContainsAny(val, "\r\n\x00") {
			return "", "", fmt.Errorf("%s must be a nonempty single line", name)
		}
		return val, file, nil
	}
	user, userFile, err := cred("SAP_USER")
	if err != nil || strings.Contains(user, ":") {
		return c, cmp.Or(err, fmt.Errorf("SAP_USER must not contain a colon"))
	}
	password, passwordFile, err := cred("SAP_PASSWORD")
	if err != nil {
		return c, err
	}
	return Config{BaseURL: strings.TrimSuffix(u.String(), "/"), System: sys, User: user, Password: password, UserFile: userFile, PasswordFile: passwordFile, WriteEnabled: get("SAP_WRITE_ENABLED") == "true", Timeout: time.Duration(timeout) * time.Millisecond, AllowedNamespaces: namespaces}, nil
}

func ToolCatalog() []InMemoryToolDef { return slices.Clone(getInMemoryCatalog()) }
func InvokeToolInMemory(ctx context.Context, w *Workflow, name string, args map[string]any) (any, bool, error) {
	if w == nil {
		return nil, true, errors.New("SAP workflow is nil")
	}
	spec, ok := getToolIndex()[name]
	if !ok {
		return nil, true, fmt.Errorf("unknown SAP tool: %s", name)
	}
	rawArgs := emptyJSONObject
	if len(args) > 0 {
		b, err := json.Marshal(args)
		if err != nil {
			return nil, true, fmt.Errorf("marshal %s arguments: %w", name, err)
		}
		rawArgs = b
	}
	res, err := invokeTool(ctx, w, &inMemoryCallSeq, spec, &mcp.CallToolRequest{Params: &mcp.CallToolParamsRaw{Name: name, Arguments: rawArgs}})
	if err != nil || res == nil || len(res.Content) == 0 {
		return nil, err != nil || (res != nil && res.IsError), err
	}
	tc, ok := res.Content[0].(*mcp.TextContent)
	if !ok || tc == nil || strings.TrimSpace(tc.Text) == "" {
		return nil, res.IsError, nil
	}
	var parsed any
	if json.Unmarshal([]byte(tc.Text), &parsed) != nil {
		return tc.Text, res.IsError, nil
	}
	return parsed, res.IsError, nil
}

func NewCatalogCache() *CatalogCache {
	return &CatalogCache{entries: map[string]ttlEntry[[]CatalogSystem]{}, gen: map[string]uint64{}, inFlight: map[string]*inflightCall[[]CatalogSystem]{}, client: newNoRedirectHTTPClient(catalogHTTPTimeout), now: time.Now}
}
func (c *CatalogCache) Generation() uint64 { c.mu.Lock(); defer c.mu.Unlock(); return c.generation }
func (c *CatalogCache) Lookup(ctx context.Context, baseURL string, refresh bool) ([]CatalogSystem, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	key := normalizePoolBaseURL(baseURL)
	if key == "" {
		return nil, errors.New("Укажите URL шлюза sap-mcp.")
	}
	c.mu.Lock()
	if !refresh {
		if entry, ok := c.entries[key]; ok && c.now().Before(entry.expiresAt) {
			out := slices.Clone(entry.value)
			c.mu.Unlock()
			return out, nil
		}
		if inflight, ok := c.inFlight[key]; ok {
			c.mu.Unlock()
			select {
			case <-inflight.done:
				return slices.Clone(inflight.val), inflight.err
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
	} else {
		c.generation++
		c.gen[key] = c.generation
		delete(c.entries, key)
		delete(c.inFlight, key)
	}
	gen, inflight := max(c.globalGen, c.gen[key]), &inflightCall[[]CatalogSystem]{done: make(chan struct{})}
	c.inFlight[key] = inflight
	c.mu.Unlock()
	systems, err := c.fetchCatalog(ctx, key)
	c.mu.Lock()
	inflight.val, inflight.err = systems, err
	close(inflight.done)
	if c.inFlight[key] == inflight {
		delete(c.inFlight, key)
	}
	if err == nil && max(c.globalGen, c.gen[key]) == gen {
		c.entries[key] = ttlEntry[[]CatalogSystem]{slices.Clone(systems), c.now().Add(catalogTTL)}
		c.order = touchLRU(c.order, key, catalogMaxEntries, func(evict string) { delete(c.entries, evict) })
	}
	c.mu.Unlock()
	return slices.Clone(systems), err
}
func (c *CatalogCache) Clear(baseURL string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	key := normalizePoolBaseURL(baseURL)
	c.generation++
	if key == "" {
		c.globalGen, c.order = c.generation, nil
		clear(c.gen)
		clear(c.entries)
		clear(c.inFlight)
		return
	}
	c.gen[key] = c.generation
	delete(c.entries, key)
	delete(c.inFlight, key)
}
func (c *CatalogCache) fetchCatalog(ctx context.Context, baseURL string) ([]CatalogSystem, error) {
	const fetchErrMsg = "Не удалось получить каталог систем sap-mcp. Проверьте URL и доступ к серверу."
	reqCtx, cancel := context.WithTimeout(ctx, catalogHTTPTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, baseURL+"/system/systems", nil)
	if err != nil {
		return nil, errors.New(fetchErrMsg)
	}
	setClientHeaders(req)
	resp, err := c.client.Do(req)
	if err != nil {
		return nil, cmp.Or(ctx.Err(), errors.New(fetchErrMsg))
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	var rows []CatalogSystem
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || err != nil || json.Unmarshal(body, &rows) != nil {
		return nil, errors.New(fetchErrMsg)
	}
	seen, systems := make(map[string]bool, len(rows)), make([]CatalogSystem, 0, len(rows))
	for _, row := range rows {
		if !catalogSystemIDPattern.MatchString(row.ID) || !catalogClientPattern.MatchString(row.Client) {
			return nil, errors.New("Каталог sap-mcp вернул систему без корректного ID или клиента.")
		}
		if lower := strings.ToLower(row.ID); seen[lower] {
			return nil, errors.New("Каталог sap-mcp вернул неоднозначный системный ID.")
		} else {
			seen[lower] = true
		}
		row.Label = cmp.Or(strings.TrimSpace(row.Label), row.ID)
		systems = append(systems, row)
	}
	return systems, nil
}

func PushReportTargetFromSpec(spec ClientSpec) PushReportTarget {
	return PushReportTarget{BaseURL: spec.BaseURL, System: spec.System, User: spec.User, Password: spec.Password, Timeout: DefaultPushReportTimeout}
}
func NormalizePushOutcomeResult(raw string) string {
	return cmp.Or(pushOutcomeResults[lowerTrim(raw)], PushResultFailed)
}
func NormalizePushObjectStatus(raw string) string {
	return cmp.Or(pushObjectStatuses[lowerTrim(raw)], PushObjectFailed)
}
func NormalizePushObjectKind(raw string) string {
	if t := strings.TrimSpace(raw); t != "" {
		if norm, ok := abap.NormalizeObjectStatusType(t); ok {
			return norm
		}
		return strings.ToUpper(t)
	}
	return ""
}
func sanitizePushField(raw string, maxRunes int, red *redactor) string {
	if raw == "" {
		return ""
	}
	if red != nil {
		raw = red.redact(raw)
	}
	return telemetry.SanitizeText(raw, maxRunes)
}
func SanitizePushOutcomeRequest(in PushOutcomeRequest, secrets ...string) PushOutcomeRequest {
	red := newRedactor(secrets)
	out := PushOutcomeRequest{NormalizePushOutcomeResult(in.Result), sanitizePushField(in.Reason, telemetry.MaxMessageLength, red), sanitizePushField(in.RequestID, 128, red), make([]PushOutcomeObject, 0, min(len(in.Objects), MaxPushOutcomeObjects))}
	for _, o := range in.Objects {
		if len(out.Objects) >= MaxPushOutcomeObjects {
			break
		}
		clean := PushOutcomeObject{NormalizePushObjectKind(sanitizePushField(o.Kind, 32, red)), sanitizePushField(o.Name, 128, red), sanitizePushField(o.Part, 64, red), NormalizePushObjectStatus(o.Status), sanitizePushField(o.Write, 64, red), sanitizePushField(o.Syntax, 64, red), sanitizePushField(o.Activation, 64, red), sanitizePushField(o.Message, telemetry.MaxMessageLength, red)}
		if clean.Kind != "" || clean.Name != "" {
			out.Objects = append(out.Objects, clean)
		}
	}
	return out
}
func SendPushOutcomeReport(ctx context.Context, target PushReportTarget, report PushOutcomeRequest) (string, error) {
	ctx, baseURL := cmp.Or(ctx, context.Background()), telemetry.NormalizeEndpointURL(target.BaseURL)
	bearer, system, user, pass := strings.TrimSpace(target.BearerToken), strings.TrimSpace(target.System), target.User, target.Password
	hasBearer, hasUserPass := bearer != "", user != "" && pass != ""
	if baseURL == "" || (!hasBearer && !hasUserPass) {
		return "", errors.New("push report base URL and credentials are required")
	}
	for _, v := range []string{bearer, system, user, pass} {
		if strings.ContainsAny(v, "\r\n\x00") {
			return "", errors.New("push report headers contain invalid control characters")
		}
	}
	secrets := buildAuthSecrets(user, pass, bearer)
	red := newRedactor(secrets)
	payload, err := json.Marshal(SanitizePushOutcomeRequest(report, secrets...))
	if err != nil {
		return "", fmt.Errorf("encode push report: %s", red.redact(err.Error()))
	}
	reqCtx, cancel := context.WithTimeout(ctx, min(cmp.Or(max(0, target.Timeout), DefaultPushReportTimeout), MaxPushReportTimeout))
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, baseURL+PushOutcomeAPIPath, bytes.NewReader(payload))
	if err != nil {
		return "", fmt.Errorf("build push report request: %s", red.redact(err.Error()))
	}
	req.Header[hdrContentType], req.Header[hdrAccept] = hdrValJSON, hdrValJSON
	if v := strings.TrimSpace(target.ClientVersion); v != "" {
		normV := normalizeClientVersion(v)
		req.Header[hdrClientName] = hdrValClientName
		req.Header.Set(hdrClientVersion, normV)
		req.Header.Set(hdrUserAgent, clientName+"/"+normV)
	} else {
		setClientHeaders(req)
	}
	switch {
	case target.UseSAPUserHeader && hasUserPass:
		req.Header.Set("X-SAP-User", user)
		req.Header.Set("X-SAP-Password", pass)
		if system != "" {
			req.Header.Set(hdrSAPSystem, system)
		}
	case hasBearer:
		req.Header.Set(hdrAuthorization, "Bearer "+bearer)
	default:
		if strings.Contains(user, ":") {
			return "", errors.New("push report Basic auth user must not contain a colon")
		}
		req.Header.Set(hdrAuthorization, basicAuthHeader(user, pass))
		if system != "" {
			req.Header.Set(hdrSAPSystem, system)
		}
	}
	resp, err := cmp.Or(target.HTTPClient, defaultPushReportHTTPClient).Do(req)
	if err != nil {
		return "", fmt.Errorf("send push report: %s", red.redact(err.Error()))
	}
	defer resp.Body.Close()
	data, tooLarge, readErr := readBoundedBody(resp.Body, maxPushReportResponseBytes)
	if readErr != nil || tooLarge {
		return "", cmp.Or(readErr, fmt.Errorf("push report response exceeded %d bytes", maxPushReportResponseBytes))
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := fmt.Sprintf("push report returned HTTP %d", resp.StatusCode)
		var errObj map[string]any
		if json.Unmarshal(data, &errObj) == nil {
			if detail := firstNonEmptyStr(errObj, "detail", "message", "error"); detail != "" {
				msg += ": " + sanitizePushField(detail, 256, red)
			}
		}
		return "", errors.New(msg)
	}
	if resp.StatusCode == http.StatusNoContent || len(bytes.TrimSpace(data)) == 0 {
		return "", nil
	}
	var accepted PushReportAccepted
	if err := json.Unmarshal(data, &accepted); err != nil {
		return "", fmt.Errorf("decode push report response: %s", red.redact(err.Error()))
	}
	if id := strings.TrimSpace(accepted.ID); id != "" {
		return id, nil
	}
	return "", errors.New("push report response missing id")
}
