package sap

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/textproto"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"sap-ade-sidecar/internal/codeexec"
	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/httputil"
)

const (
	clientName               = "takt"
	defaultClientVersion     = "dev"
	maxResponseBytes         = 16 << 20
	maxOptionsResponseBytes  = 64 << 10
	maxPooledBufferCap       = 256 << 10
	defaultClassSearchLimit  = 100
	maxClassSearchLimit      = 500
	bridgeStatusCacheTTL     = 60 * time.Second
	maxSAPRequestConcurrency = 2
	defaultMax503Retries     = 3
	defaultRetry503BaseDelay = 200 * time.Millisecond
	maxRetry503Delay         = 5 * time.Second
	defaultRetry429Seconds   = 5
	maxRetry429Delay         = 30 * time.Second
	sourceNamePattern        = `^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_<>]+$`
	methodNamePattern        = `^(?:(?:/[A-Za-z0-9_]+/)?[A-Za-z_][A-Za-z0-9_]{0,29}~)?[A-Za-z_][A-Za-z0-9_]{0,29}$`
	customerNamePattern      = `^(?:[ZYzy][A-Za-z0-9_]*|/[A-Za-z0-9_]+/[A-Za-z0-9_]+)$`
)

var (
	sourceName           = regexp.MustCompile(sourceNamePattern)
	methodName           = regexp.MustCompile(methodNamePattern)
	customerPattern      = regexp.MustCompile(customerNamePattern)
	namespaceName        = regexp.MustCompile(`^/[A-Za-z0-9_]+/$`)
	hdrAuthorization     = textproto.CanonicalMIMEHeaderKey("Authorization")
	hdrSAPSystem         = textproto.CanonicalMIMEHeaderKey("X-SAP-System")
	hdrClientName        = textproto.CanonicalMIMEHeaderKey("X-Client-Name")
	hdrClientVersion     = textproto.CanonicalMIMEHeaderKey("X-Client-Version")
	hdrUserAgent         = textproto.CanonicalMIMEHeaderKey("User-Agent")
	hdrAccept            = textproto.CanonicalMIMEHeaderKey("Accept")
	hdrContentType       = textproto.CanonicalMIMEHeaderKey("Content-Type")
	hdrValClientName     = []string{clientName}[:1:1]
	hdrValJSON           = []string{"application/json"}[:1:1]
	codeExecAbsentCodes  = []string{"BRIDGE_UNAVAILABLE", "OPERATION_UNSUPPORTED", "GATEWAY_404", "HTTP_404", "HTTP_405", "HTTP_501"}
	defaultClientHeaders = &clientHeaderValues{defaultClientVersion, []string{defaultClientVersion}[:1:1], []string{clientName + "/" + defaultClientVersion}[:1:1]}
	currentClientHeaders atomic.Pointer[clientHeaderValues]
	responseBufPool      = sync.Pool{New: func() any { return bytes.NewBuffer(make([]byte, 0, 4<<10)) }}

	historyListResponse   = staticSchema(objS("type:s1,name:s1,total:i,moments:a", Object{"type": stringSchema(1, 16, ""), "name": stringSchema(1, 40, ""), "moments": arraySchema(objS("at:s,trkorr:s,text:s,author:s,parts:as,wholeObject:b", Object{"at": stringSchema(14, 14, `^[0-9]{14}$`), "trkorr": stringSchema(0, 20, ""), "parts": arraySchema(s1)}))}))
	historySourceResponse = staticSchema(objS("type:s1,name:s1,lines:as1,etag=", Object{"type": stringSchema(1, 16, ""), "name": stringSchema(1, 40, "")}))

	_ codeexec.Executor = (*API)(nil)
)

type (
	clientHeaderValues struct {
		version                        string
		versionHeader, userAgentHeader []string
	}
	Target struct {
		Type    string `json:"type"`
		Name    string `json:"name"`
		Method  string `json:"method,omitempty"`
		Section string `json:"section,omitempty"`
	}
	Input struct {
		Target
		Source              *string                        `json:"source,omitempty"`
		ExpectedETag        string                         `json:"expectedEtag,omitempty"`
		Transport           string                         `json:"transport,omitempty"`
		UpdateTasks         bool                           `json:"updateTasks,omitempty"`
		WithPackages        bool                           `json:"withPackages,omitempty"`
		HeaderOnly          bool                           `json:"headerOnly,omitempty"`
		PackageName         string                         `json:"packageName,omitempty"`
		SuperPackage        string                         `json:"superPackage,omitempty"`
		TransportLayer      string                         `json:"transportLayer,omitempty"`
		Description         string                         `json:"description,omitempty"`
		State               string                         `json:"state,omitempty"`
		Status              string                         `json:"status,omitempty"`
		User                string                         `json:"user,omitempty"`
		Text                string                         `json:"text,omitempty"`
		Language            string                         `json:"language,omitempty"`
		Query               string                         `json:"query,omitempty"`
		Limit               int                            `json:"limit,omitempty"`
		Offset              int                            `json:"offset,omitempty"`
		At                  string                         `json:"at,omitempty"`
		Part                string                         `json:"part,omitempty"`
		IncludeContext      *bool                          `json:"includeContext,omitempty"`
		ContextNeighbors    *int                           `json:"contextNeighbors,omitempty"`
		Tables              map[string][]map[string]string `json:"tables,omitempty"`
		Components          []Object                       `json:"components,omitempty"`
		EnhancementCategory *string                        `json:"enhancementCategory,omitempty"`
		Sections            []classBlock                   `json:"sections,omitempty"`
		Methods             []classBlock                   `json:"methods,omitempty"`
		Parts               []classBlock                   `json:"parts,omitempty"`
		ClassParts          map[string][]string            `json:"classParts,omitempty"`
		SyntaxClassParts    map[string][]string            `json:"syntaxClassParts,omitempty"`
		RunMode             string                         `json:"runMode,omitempty"`
		Table               string                         `json:"table,omitempty"`
		Fields              tableFields                    `json:"fields,omitempty"`
		Where               string                         `json:"where,omitempty"`
		MaxRows             int                            `json:"maxRows,omitempty"`
		ContextLines        int                            `json:"contextLines,omitempty"`
		definitionRequest
		Packages          []string           `json:"packages,omitempty"`
		Regex             bool               `json:"regex,omitempty"`
		MaxResults        int                `json:"maxResults,omitempty"`
		Confirmation      string             `json:"confirmation,omitempty"`
		Component         string             `json:"component,omitempty"`
		Kind              string             `json:"kind,omitempty"`
		Visibility        string             `json:"visibility,omitempty"`
		TypeSpec          string             `json:"typeSpec,omitempty"`
		Lines             []string           `json:"lines,omitempty"`
		Exceptions        []string           `json:"exceptions,omitempty"`
		Parameters        []Object           `json:"parameters,omitempty"`
		IsStatic          bool               `json:"isStatic,omitempty"`
		IsAbstract        bool               `json:"isAbstract,omitempty"`
		IsFinal           bool               `json:"isFinal,omitempty"`
		Redefinition      bool               `json:"redefinition,omitempty"`
		FunctionGroup     string             `json:"functionGroup,omitempty"`
		FunctionName      string             `json:"functionName,omitempty"`
		ShortText         string             `json:"shortText,omitempty"`
		RemoteEnabled     bool               `json:"remoteEnabled,omitempty"`
		Importing         []Object           `json:"importing,omitempty"`
		Exporting         []Object           `json:"exporting,omitempty"`
		Changing          []Object           `json:"changing,omitempty"`
		FunctionTables    []Object           `json:"functionTables,omitempty"`
		Operations        []Object           `json:"operations,omitempty"`
		MaintenanceDialog *MaintenanceDialog `json:"maintenanceDialog,omitempty"`
	}
	bridgeStatusCache struct {
		mu      sync.Mutex
		val     Object
		expires time.Time
		flight  *inflightCall[Object]
		gen     uint64
	}
	API struct {
		Config                                                           Config
		client                                                           *http.Client
		slots                                                            chan struct{}
		authorization                                                    string
		authHeader, systemHeader                                         []string
		redactor                                                         *redactor
		bridgeCache                                                      bridgeStatusCache
		waitRetry                                                        func(ctx context.Context, delay time.Duration) error
		log, serverLog, httpLog, wfLog, bridgeLog, repoLog, transportLog *Logger
	}
	LockStatusResponse struct {
		Type        string  `json:"type"`
		Name        string  `json:"name"`
		Locked      bool    `json:"locked"`
		Owner       *string `json:"owner"`
		Own         bool    `json:"own"`
		Transaction *string `json:"transaction,omitempty"`
		Since       *string `json:"since,omitempty"`
		LockObject  *string `json:"lockObject,omitempty"`
	}
)

func init()                 { currentClientHeaders.Store(defaultClientHeaders) }
func ClientVersion() string { return cmp.Or(currentClientHeaders.Load(), defaultClientHeaders).version }
func SetClientVersion(version string) {
	if v := normalizeClientVersion(version); v == defaultClientVersion {
		currentClientHeaders.Store(defaultClientHeaders)
	} else {
		currentClientHeaders.Store(&clientHeaderValues{v, []string{v}[:1:1], []string{clientName + "/" + v}[:1:1]})
	}
}
func normalizeClientVersion(version string) string {
	if v := strings.TrimSpace(version); v != "" && strings.IndexFunc(v, func(r rune) bool { return r < 0x20 || r == 0x7f }) < 0 {
		return v
	}
	return defaultClientVersion
}
func setClientHeaders(req *http.Request) {
	h := cmp.Or(currentClientHeaders.Load(), defaultClientHeaders)
	req.Header[hdrClientName], req.Header[hdrClientVersion], req.Header[hdrUserAgent] = hdrValClientName, h.versionHeader, h.userAgentHeader
}
func clientUserAgent(version string) string {
	return clientName + "/" + normalizeClientVersion(version)
}
func validMethodName(name string) bool {
	q, _, qual := strings.Cut(name, "~")
	return len(name) <= 61 && methodName.MatchString(name) && (!qual || len(q) <= 30)
}
func sourceETag(lines []string) string {
	h := sha256.New()
	for i, line := range lines {
		if i > 0 {
			_, _ = io.WriteString(h, "\n")
		}
		_, _ = io.WriteString(h, line)
	}
	return `"` + hex.EncodeToString(h.Sum(nil)) + `"`
}
func (c Config) ownsObjectName(name string) bool {
	return customerPattern.MatchString(name) && (!strings.HasPrefix(name, "/") || c.AllowedNamespaces[strings.ToUpper(name[:strings.LastIndexByte(name, '/')+1])])
}
func normalize(t Target) (Target, error) {
	normType, ok := abap.NormalizeSourceType(t.Type)
	if !ok {
		return t, problem("INVALID_TARGET", "Unsupported source object type")
	}
	t.Type = normType
	switch {
	case len(t.Name) > 40 || !sourceName.MatchString(t.Name) || (t.Method != "" && !validMethodName(t.Method)) || (t.Section != "" && sectionKeys[t.Section] == ""):
		return t, problem("INVALID_TARGET", "Invalid source object, method or section name")
	case (t.Method != "" || t.Section != "") && t.Type != "CLASS":
		return t, problem("INVALID_TARGET", "method/section applies only to CLASS")
	case t.Method != "" && t.Section != "":
		return t, problem("INVALID_TARGET", "Choose method or section")
	}
	t.Name, t.Method = strings.ToUpper(t.Name), strings.ToUpper(t.Method)
	return t, nil
}
func sourcePath(t Target) (string, error) {
	t, err := normalize(t)
	if err != nil {
		return "", err
	}
	return "/api/ide/source/" + t.Type + "/" + url.PathEscape(t.Name) + condStr(t.Method != "", "/method/"+url.PathEscape(t.Method), "") + condStr(t.Section != "", "/section/"+url.PathEscape(t.Section), ""), nil
}

func NewAPI(c Config) *API {
	auth, red := basicAuthHeader(c.User, c.Password), newRedactor(c.LogSecrets())
	logger := cmp.Or(c.Logger, newLoggerWithRedactor(LoadLogConfig(os.LookupEnv), red, os.Stderr))
	return &API{
		Config: c, client: newNoRedirectHTTPClient(c.Timeout), slots: make(chan struct{}, maxSAPRequestConcurrency),
		authorization: auth, authHeader: []string{auth}[:1:1], systemHeader: []string{c.System}[:1:1], redactor: red,
		log: logger, serverLog: logger.WithNS("sidecar:server"), httpLog: logger.WithNS("sidecar:http"), wfLog: logger.WithNS("sidecar:workflow"),
		bridgeLog: logger.WithNS("sidecar:bridge"), repoLog: logger.WithNS("sidecar:repo"), transportLog: logger.WithNS("sidecar:transport"),
	}
}
func (a *API) Close() {
	if a != nil && a.client != nil {
		a.client.CloseIdleConnections()
	}
}
func (a *API) sanitize(text string) string { return truncateRunes(a.redactCredentials(text), 2000) }
func (a *API) redactCredentials(text string) string {
	if a == nil || a.redactor == nil {
		return text
	}
	return a.redactor.redact(text)
}
func retry429Delay(headerVal string) time.Duration {
	return min(time.Duration(cmp.Or(httputil.ParseRetryAfterSeconds(headerVal, 0, defaultRetry429Seconds), defaultRetry429Seconds))*time.Second, maxRetry429Delay)
}
func retry503Backoff(base time.Duration, attempt int) time.Duration {
	if base <= 0 {
		return 0
	}
	for range attempt {
		if base >= maxRetry503Delay/2 {
			return maxRetry503Delay
		}
		base *= 2
	}
	return min(base, maxRetry503Delay)
}
func (a *API) sleepRetry(ctx context.Context, delay time.Duration) error {
	if a != nil && a.waitRetry != nil {
		return cmp.Or(notCancelled(ctx), a.waitRetry(ctx, delay))
	}
	return waitRetry(ctx, delay)
}
func (a *API) cachedBridgeStatus(ctx context.Context) (Object, error) {
	for {
		a.bridgeCache.mu.Lock()
		if a.bridgeCache.val != nil && time.Now().Before(a.bridgeCache.expires) {
			val := a.bridgeCache.val
			a.bridgeCache.mu.Unlock()
			a.bridgeLog.Debug(ctx, "bridge status cache hit")
			return val, nil
		}
		if f := a.bridgeCache.flight; f != nil {
			a.bridgeCache.mu.Unlock()
			select {
			case <-f.done:
				if ctx.Err() == nil && isCancelledErr(f.err) {
					continue
				}
				return f.val, f.err
			case <-ctx.Done():
				return nil, notCancelled(ctx)
			}
		}
		f, startGen := &inflightCall[Object]{done: make(chan struct{})}, a.bridgeCache.gen
		a.bridgeCache.flight = f
		a.bridgeCache.mu.Unlock()
		a.bridgeLog.Debug(ctx, "bridge status cache miss")
		raw, err := a.Request(ctx, "GET", "/api/ide/bridge/status", nil, nil, false)
		status, _ := raw.(Object)
		a.bridgeCache.mu.Lock()
		f.val, f.err = status, err
		if err == nil && status != nil && a.bridgeCache.gen == startGen {
			a.bridgeCache.val, a.bridgeCache.expires = status, time.Now().Add(bridgeStatusCacheTTL)
		}
		if a.bridgeCache.flight == f {
			a.bridgeCache.flight = nil
		}
		close(f.done)
		a.bridgeCache.mu.Unlock()
		return status, err
	}
}
func (a *API) invalidateBridgeStatus(ctx context.Context) {
	a.bridgeCache.mu.Lock()
	a.bridgeCache.val, a.bridgeCache.expires = nil, time.Time{}
	a.bridgeCache.gen++
	a.bridgeCache.mu.Unlock()
	a.bridgeLog.Debug(ctx, "bridge status cache invalidated")
}
func (a *API) acquireSlot(ctx context.Context) (time.Duration, error) {
	select {
	case a.slots <- struct{}{}:
		return 0, nil
	default:
		start := time.Now()
		select {
		case a.slots <- struct{}{}:
			return time.Since(start), nil
		case <-ctx.Done():
			return 0, notCancelled(ctx)
		}
	}
}
func (a *API) applyBaseHeaders(req *http.Request) {
	req.Header[hdrAuthorization], req.Header[hdrSAPSystem], req.Header[hdrAccept] = a.authHeader, a.systemHeader, hdrValJSON
	setClientHeaders(req)
}
func (a *API) Request(ctx context.Context, method, path string, body any, headers map[string]string, mutation bool) (any, error) {
	var value any
	return value, a.request(ctx, method, path, body, headers, mutation, maxResponseBytes, &value)
}
func validateIDEPath(path string) (string, error) {
	if !strings.HasPrefix(path, "/api/ide/") || strings.Contains(path, "://") {
		return "", problem("INVALID_PATH", "Expected an IDE API path")
	}
	diagnosticPath, _, _ := strings.Cut(path, "?")
	return diagnosticPath, nil
}
func (a *API) OptionsAllow(ctx context.Context, path string) (status int, allow []string, objectAbsent bool, err error) {
	diagnosticPath, err := validateIDEPath(path)
	if err = cmp.Or(err, notCancelled(ctx)); err != nil {
		return 0, nil, false, err
	}
	if _, err = a.acquireSlot(ctx); err != nil {
		return 0, nil, false, err
	}
	defer func() { <-a.slots }()
	if err = notCancelled(ctx); err != nil {
		return 0, nil, false, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodOptions, a.Config.BaseURL+path, nil)
	if err != nil {
		return 0, nil, false, err
	}
	a.applyBaseHeaders(req)
	netErr := func(msg string) error {
		return cmp.Or(notCancelled(ctx), problem("NETWORK_ERROR", msg, Object{"mutationMayHaveOccurred": false, "method": http.MethodOptions, "path": diagnosticPath}))
	}
	resp, err := a.client.Do(req)
	if err != nil {
		return 0, nil, false, netErr("OPTIONS probe failed or timed out")
	}
	defer resp.Body.Close()
	data, readErr := io.ReadAll(io.LimitReader(resp.Body, maxOptionsResponseBytes))
	if readErr != nil {
		return 0, nil, false, netErr("OPTIONS probe response read failed")
	}
	seen := map[string]bool{}
	for _, raw := range resp.Header.Values("Allow") {
		for part := range strings.SplitSeq(raw, ",") {
			if tok := upperTrim(part); tok != "" && !seen[tok] {
				seen[tok], allow = true, append(allow, tok)
			}
		}
	}
	var p Object
	if resp.StatusCode == http.StatusNotFound && len(data) > 0 && json.Unmarshal(data, &p) == nil {
		objectAbsent = sapAbsenceStatus(resp.StatusCode, p)
	}
	return resp.StatusCode, allow, objectAbsent, nil
}
func mutationRetryPolicy(mutation bool) failure.RetryPolicy {
	return map[bool]failure.RetryPolicy{true: failure.RetryAfterReconcile, false: failure.RetryNone}[mutation]
}

func (a *API) request(ctx context.Context, method, path string, body any, headers map[string]string, mutation bool, limit int64, output any) error {
	diagnosticPath, err := validateIDEPath(path)
	if err = cmp.Or(err, notCancelled(ctx)); err != nil {
		return err
	}
	httpLog := a.httpLog
	logDebug, logWarn := httpLog.Enabled(ctx, LevelDebug), httpLog.Enabled(ctx, LevelWarn)
	slotWait, err := a.acquireSlot(ctx)
	if err != nil {
		return err
	}
	defer func() { <-a.slots }()
	if slotWait > 5*time.Millisecond && logDebug {
		httpLog.Debug(ctx, "http semaphore wait", "method", method, "path", diagnosticPath, "waitMs", slotWait.Milliseconds())
	} else {
		httpLog.Trace(ctx, "http semaphore acquired", "method", method, "path", diagnosticPath, "waitMs", slotWait.Milliseconds())
	}
	if err := notCancelled(ctx); err != nil {
		return err
	}
	var encoded []byte
	if body != nil {
		if encoded, err = json.Marshal(body); err != nil {
			return err
		}
	}
	maxRetries, baseDelay := defaultMax503Retries, defaultRetry503BaseDelay
	if a != nil {
		if a.Config.Max503Retries < 0 {
			maxRetries, baseDelay = 0, 0
		} else {
			maxRetries, baseDelay = cmp.Or(a.Config.Max503Retries, defaultMax503Retries), cmp.Or(a.Config.Retry503BaseDelay, defaultRetry503BaseDelay)
		}
	}
	networkError := func(started time.Time, cause error) error {
		code, message, retry := "NETWORK_ERROR", "Request failed or timed out; no automatic retry was made", map[bool]failure.RetryPolicy{true: failure.RetryAfterReconcile, false: failure.RetrySafe}[mutation]
		if ctx.Err() != nil {
			code, message, retry = "CANCELLED", "MCP request cancelled; an already sent mutation may have completed", failure.RetryNone
		}
		if cause != nil {
			if ctx.Err() != nil && logDebug {
				httpLog.Debug(ctx, "http request cancelled", "method", method, "path", diagnosticPath, "mutation", mutation, "durationMs", time.Since(started).Milliseconds(), "err", cause.Error())
			} else if ctx.Err() == nil && logWarn {
				httpLog.Warn(ctx, "http request failed", "method", method, "path", diagnosticPath, "mutation", mutation, "durationMs", time.Since(started).Milliseconds(), "err", cause.Error())
			}
		}
		return &ToolError{Code: code, Message: message, Phase: "http", Effect: failure.EffectFromBool(mutation), Retry: retry, Details: Object{"mutationMayHaveOccurred": mutation, "method": method, "path": diagnosticPath}, cause: cause}
	}
	var response *http.Response
	var started time.Time
	for attempt := 0; attempt <= maxRetries; attempt++ {
		if err := notCancelled(ctx); err != nil {
			return err
		}
		var bodyReader io.Reader
		if encoded != nil {
			bodyReader = bytes.NewReader(encoded)
		}
		req, err := http.NewRequestWithContext(ctx, method, a.Config.BaseURL+path, bodyReader)
		if err != nil {
			return err
		}
		a.applyBaseHeaders(req)
		if body != nil {
			req.Header[hdrContentType] = hdrValJSON
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		if logDebug || logWarn {
			started = time.Now()
		}
		resp, err := a.client.Do(req)
		if err != nil {
			return networkError(started, err)
		}
		if attempt < maxRetries && (resp.StatusCode == http.StatusTooManyRequests || (!mutation && resp.StatusCode == http.StatusServiceUnavailable)) {
			is429 := resp.StatusCode == http.StatusTooManyRequests
			msg, delay := condStr(is429, "http 429 received, retrying after Retry-After", "http 503 received, retrying with backoff"), retry503Backoff(baseDelay, attempt)
			if is429 {
				delay = retry429Delay(resp.Header.Get("Retry-After"))
			}
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
			_ = resp.Body.Close()
			if logWarn {
				httpLog.Warn(ctx, msg, "method", method, "path", diagnosticPath, "status", resp.StatusCode, "mutation", mutation, "attempt", attempt+1, "maxRetries", maxRetries, "delayMs", delay.Milliseconds())
			}
			if err := a.sleepRetry(ctx, delay); err != nil {
				return err
			}
			continue
		}
		response = resp
		break
	}
	defer response.Body.Close()
	buf := responseBufPool.Get().(*bytes.Buffer)
	buf.Reset()
	defer func() {
		if buf.Cap() <= maxPooledBufferCap {
			buf.Reset()
			responseBufPool.Put(buf)
		}
	}()
	if response.ContentLength > 0 && response.ContentLength <= limit {
		buf.Grow(int(response.ContentLength) + 1)
	}
	if _, err := buf.ReadFrom(io.LimitReader(response.Body, limit+1)); err != nil {
		return networkError(started, err)
	}
	data := buf.Bytes()
	if int64(len(data)) > limit {
		if logWarn {
			httpLog.Warn(ctx, "http response exceeded limit", "method", method, "path", diagnosticPath, "status", response.StatusCode, "limitBytes", limit, "mutation", mutation, "durationMs", time.Since(started).Milliseconds())
		}
		return &ToolError{Code: "RESPONSE_TOO_LARGE", Message: "SAP REST response exceeded the adapter limit", Phase: "http", Effect: failure.EffectFromBool(mutation), Retry: mutationRetryPolicy(mutation), Details: Object{"status": response.StatusCode, "limitBytes": limit, "mutationMayHaveOccurred": mutation}}
	}
	if logDebug {
		httpLog.Debug(ctx, "http request completed", "method", method, "path", diagnosticPath, "status", response.StatusCode, "reqBytes", len(encoded), "respBytes", len(data), "durationMs", time.Since(started).Milliseconds(), "mutation", mutation)
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return a.httpStatusError(method, diagnosticPath, response, data, mutation)
	}
	if len(data) > 0 {
		if unmarshalErr := json.Unmarshal(data, output); unmarshalErr != nil {
			httpLog.Debug(ctx, "http json decode failed", "method", method, "path", diagnosticPath, "status", response.StatusCode, "respBytes", len(data), "err", unmarshalErr.Error())
			return &ToolError{Code: "INVALID_RESPONSE", Message: "SAP REST response does not match the required JSON contract", Phase: "http", Effect: failure.EffectFromBool(mutation), Retry: mutationRetryPolicy(mutation), Details: Object{"status": response.StatusCode, "mutationMayHaveOccurred": mutation}, cause: unmarshalErr}
		}
	}
	return nil
}

func (a *API) httpStatusError(method, diagnosticPath string, response *http.Response, data []byte, mutation bool) error {
	var p Object
	if json.Unmarshal(data, &p) != nil {
		p = nil
	}
	if method == http.MethodGet && strings.HasPrefix(diagnosticPath, "/api/ide/tables/") && strings.HasSuffix(diagnosticPath, "/data") {
		return a.tableReadHTTPError(response.StatusCode, p)
	}
	preWriteRejected := mutation && (response.StatusCode == http.StatusBadRequest || response.StatusCode == http.StatusPreconditionFailed || response.StatusCode == http.StatusTooManyRequests)
	d := Object{"status": response.StatusCode, "method": method, "path": diagnosticPath, "mutationMayHaveOccurred": mutation && !preWriteRejected}
	for _, k := range []string{"title", "detail", "owner", "rfcKey"} {
		if s, ok := p[k].(string); ok {
			d[k] = a.sanitize(s)
		}
	}
	if strings.TrimSpace(str(d, "detail")) == "" {
		if s := firstNonEmptyStr(p, "message", "error"); s != "" {
			d["detail"] = a.sanitize(s)
		} else if p == nil && response.StatusCode == http.StatusBadRequest && strings.HasPrefix(strings.ToLower(response.Header.Get("Content-Type")), "text/plain") {
			if s := strings.TrimSpace(string(data)); s != "" && !strings.HasPrefix(s, "<") {
				d["detail"] = a.sanitize(s)
			}
		}
	}
	if code := str(p, "code"); code != "" {
		d["backendCode"] = a.sanitize(code)
	} else if n, ok := p["code"].(float64); ok && n == float64(int(n)) {
		d["backendCode"] = strconv.Itoa(int(n))
	}
	setIf(d, etagPattern.MatchString(str(p, "diff")), "currentEtag", p["diff"])
	status, det := httpStatus(response.StatusCode), strings.TrimSpace(str(d, "detail"))
	httpCode, eff := "HTTP_"+status, failure.EffectFromBool(mutation && !preWriteRejected)
	_, retry := failure.ClassifyCode(httpCode, eff, condStr(mutation, "http", "read"))
	return &ToolError{httpCode, "SAP REST request returned HTTP " + status + condStr(det != "", ": "+det, ""), "http", eff, retry, d, sapAbsenceStatus(response.StatusCode, p), preWriteRejected, nil}
}
func requestDTO[T any](ctx context.Context, a *API, method, path string, body any, mutation bool, limit int64) (T, error) {
	var result *T
	err := a.request(ctx, method, path, body, nil, mutation, limit, &result)
	if err == nil && result == nil {
		err = problem("INVALID_RESPONSE", "Expected a structured SAP REST response")
	}
	if err != nil {
		var zero T
		return zero, err
	}
	return *result, nil
}
func (a *API) Source(ctx context.Context, t Target, state string) (Object, error) {
	if state != "" && t.Type != "FUNCTION" {
		return nil, problem("INVALID_TARGET", "state applies only to FUNCTION")
	}
	path, err := sourcePath(t)
	if err != nil {
		return nil, err
	}
	return a.validated(ctx, "GET", path+condStr(state != "", "?state="+state, ""), nil, nil, false, sourceResponse)
}
func (a *API) SearchClasses(ctx context.Context, query string, limit int) (Object, error) {
	return a.searchObjects(ctx, query, "CLAS", defaultLimit(limit, defaultClassSearchLimit), classSearchResponse)
}
func (a *API) searchObjects(ctx context.Context, query, kind string, limit int, schema *compiledSchema) (Object, error) {
	params := url.Values{"q": {query}, "max": {strconv.Itoa(limit)}}
	if kind != "" {
		params.Set("type", kind)
	}
	path := "/api/ide/objects/search?" + params.Encode()
	data, err := a.Request(ctx, "GET", path, nil, nil, false)
	if err = cmp.Or(err, a.validateResponse(ctx, "GET", path, data, schema)); err != nil {
		return nil, err
	}
	objects := data.([]any)
	return Object{"objects": objects, "count": len(objects), "limitReached": len(objects) >= limit}, nil
}
func (a *API) validateResponse(ctx context.Context, method, path string, data any, schema *compiledSchema) error {
	if err := schema.validate(data); err != nil {
		if a.httpLog.Enabled(ctx, LevelDebug) {
			diagnosticPath, _, _ := strings.Cut(path, "?")
			a.httpLog.Debug(ctx, "http response schema validation failed", "method", method, "path", diagnosticPath, "err", err.Error())
		}
		return problem("INVALID_RESPONSE", "Backend response does not match the required contract")
	}
	return nil
}
func readBoundedBody(r io.Reader, limit int64) ([]byte, bool, error) {
	data, err := io.ReadAll(io.LimitReader(r, limit+1))
	return data, int64(len(data)) > limit, err
}
func (a *API) tableQuery(ctx context.Context, table, fields, where string, maxRows int, schema *compiledSchema) (Object, error) {
	q := url.Values{"fields": {fields}, "where": {where}, "max": {strconv.Itoa(maxRows)}}
	path := "/api/ide/tables/" + table + "/data?" + q.Encode()
	if schema != nil {
		return a.validated(ctx, "GET", path, nil, nil, false, schema)
	}
	raw, err := a.Request(ctx, "GET", path, nil, nil, false)
	if err != nil {
		return nil, err
	}
	res, ok := raw.(Object)
	if !ok {
		return nil, problem("INVALID_RESPONSE", "Expected a structured SAP table response")
	}
	return res, nil
}
func (a *API) validated(ctx context.Context, method, path string, body any, headers map[string]string, mutation bool, schema *compiledSchema) (Object, error) {
	data, err := a.Request(ctx, method, path, body, headers, mutation)
	if err = cmp.Or(err, a.validateResponse(ctx, method, path, data, schema)); err != nil {
		return nil, err
	}
	return data.(map[string]any), nil
}
func (a *API) validatedNamed(ctx context.Context, method, path string, body any, headers map[string]string, mutation bool, schema *compiledSchema, key, expectName, expectType, errMsg string) (Object, error) {
	res, err := a.validated(ctx, method, path, body, headers, mutation, schema)
	if err == nil && (!strings.EqualFold(str(res, key), expectName) || (expectType != "" && !strings.EqualFold(str(res, "type"), expectType))) {
		return nil, problem("INVALID_RESPONSE", errMsg)
	}
	return res, err
}
func (a *API) ReadLockStatus(ctx context.Context, objectType, objectName string) (*LockStatusResponse, error) {
	t, err := normalize(Target{Type: upperTrim(objectType), Name: upperTrim(objectName)})
	if err != nil {
		return nil, err
	}
	raw, err := a.validatedNamed(ctx, "GET", "/api/ide/locks/"+t.Type+"/"+url.PathEscape(t.Name), nil, nil, false, lockResponse, "name", t.Name, t.Type, "Lock response belongs to another object")
	if err != nil {
		return nil, err
	}
	opt := func(keys ...string) *string {
		if v := strings.TrimSpace(a.sanitize(firstNonEmptyStr(raw, keys...))); v != "" {
			return &v
		}
		return nil
	}
	return &LockStatusResponse{t.Type, t.Name, boolean(raw, "locked"), opt("owner"), boolean(raw, "own"), opt("transaction", "tcode"), opt("since", "timestamp"), opt("lockObject", "object")}, nil
}
func (a *API) ListObjectHistory(ctx context.Context, target Target, offset, limit int) (Object, error) {
	return a.historyRead(ctx, target, "?"+url.Values{"offset": {strconv.Itoa(offset)}, "limit": {strconv.Itoa(defaultLimit(limit, 20))}}.Encode(), historyListResponse)
}
func (a *API) ReadHistorySource(ctx context.Context, target Target, at string) (Object, error) {
	return a.historyRead(ctx, target, "/source?"+url.Values{"at": {at}}.Encode(), historySourceResponse)
}
func (a *API) historyRead(ctx context.Context, target Target, suffix string, schema *compiledSchema) (Object, error) {
	name := strings.ToUpper(target.Name)
	return a.validatedNamed(ctx, "GET", "/api/ide/history/"+target.Type+"/"+url.PathEscape(name)+suffix, nil, nil, false, schema, "name", name, target.Type, "History response belongs to another object")
}

func (a *API) ExecuteCodeCall(ctx context.Context, req codeexec.BridgeCallRequest) (*codeexec.BridgeCallResponse, error) {
	if a == nil {
		return nil, codeexec.NewBridgeUnavailableFailure(nil)
	}
	switch {
	case policy.CodeExecMode(lowerTrim(string(req.Mode))) != policy.CodeExecModeCall:
		return nil, failure.New(policy.CodeExecModeUnsupported, "code_exec", failure.EffectNone, failure.RetryNone, "Мост Phase 1A поддерживает только mode=\"call\".")
	case req.Commit && req.ForceRollback:
		return nil, failure.New(codeexec.CodeInvalidArguments, "code_exec", failure.EffectNone, failure.RetryNone, "Несовместимые флаги commit=true и forceRollback=true.")
	}
	if !req.Commit {
		req.ForceRollback = true
	}
	req.TimeoutMs = cmp.Or(max(0, req.TimeoutMs), codeexec.DefaultTimeoutMs)
	if req.TimeoutMs < codeexec.MinTimeoutMs || req.TimeoutMs > codeexec.MaxTimeoutMs {
		return nil, failure.New(codeexec.CodeInvalidArguments, "code_exec", failure.EffectNone, failure.RetryNone, "timeoutMs выходит за допустимые пределы [1000..30000].")
	}
	req.MaxOutputBytes, req.MaxTableRows = cmp.Or(max(0, req.MaxOutputBytes), codeexec.DefaultMaxOutputBytes), cmp.Or(max(0, req.MaxTableRows), codeexec.DefaultMaxTableRows)
	callCtx := ctx
	if d, ok := ctx.Deadline(); !ok || time.Until(d) > time.Duration(req.TimeoutMs)*time.Millisecond {
		var cancel context.CancelFunc
		callCtx, cancel = context.WithTimeout(ctx, time.Duration(req.TimeoutMs)*time.Millisecond)
		defer cancel()
	}
	resp, err := requestDTO[codeexec.BridgeCallResponse](callCtx, a, http.MethodPost, codeexec.BridgeHTTPPath, req, req.Commit, maxResponseBytes)
	if err != nil {
		if isCodeExecBridgeAbsentError(err) {
			return nil, codeexec.NewBridgeUnavailableFailure(err)
		}
		return nil, err
	}
	switch resp.Subrc {
	case codeexec.SubrcClientForbidden:
		return nil, failure.New(policy.CodeExecEnvForbidden, "code_exec", failure.EffectNone, failure.RetryNone, "ABAP-мост Z_MCP_EXEC_CALL отклонил запуск: мандант SAP не относится к категории DEV/Sandbox (T000-CCCATEGORY).", map[string]any{"subrc": resp.Subrc})
	case codeexec.SubrcAuthDenied:
		return nil, failure.New("CODE_EXEC_AUTH_DENIED", "code_exec", failure.EffectNone, failure.RetryAfterUserAction, "Недостаточно полномочий SAP для запуска Z_MCP_EXEC_CALL (требуются S_RFC и Z_MCP_EXEC ACTVT=16).", map[string]any{"subrc": resp.Subrc})
	}
	if req.ForceRollback && !resp.RollbackVerified {
		return nil, failure.New(codeexec.CodeRollbackUnverified, "code_exec", failure.EffectUnknown, failure.RetryNone, "ABAP-мост Z_MCP_EXEC_CALL не подтвердил выполнение ROLLBACK WORK (rollbackVerified=false).", map[string]any{"subrc": resp.Subrc})
	}
	return &resp, nil
}
func (a *API) ExecuteCall(ctx context.Context, req codeexec.BridgeCallRequest) (*codeexec.BridgeCallResponse, error) {
	return a.ExecuteCodeCall(ctx, req)
}
func (a *API) ProbeCodeExecBridge(ctx context.Context) (bool, error) {
	if a == nil {
		return false, codeexec.NewBridgeUnavailableFailure(nil)
	}
	status, allow, _, err := a.OptionsAllow(ctx, codeexec.BridgeHTTPPath)
	if err != nil {
		return false, err
	}
	return status != http.StatusNotFound && status != http.StatusMethodNotAllowed && status != http.StatusNotImplemented && (slices.Contains(allow, http.MethodPost) || (status >= 200 && status < 300)), nil
}
func isCodeExecBridgeAbsentError(err error) bool {
	var te *ToolError
	if errors.As(err, &te) && te != nil {
		code := upperTrim(te.Code)
		st, _ := te.Details["status"].(int)
		if code == "OBJECT_NOT_FOUND" || slices.Contains(codeExecAbsentCodes, code) || st == http.StatusNotFound || st == http.StatusMethodNotAllowed || st == http.StatusNotImplemented {
			return true
		}
		for _, k := range []string{"detail", "title", "backendCode"} {
			if low := strings.ToLower(str(te.Details, k)); strings.Contains(low, "z_mcp_exec_call") || strings.Contains(low, "function_not_found") || strings.Contains(low, "bridge_unavailable") {
				return true
			}
		}
	}
	f, ok := failure.As(err)
	return ok && f != nil && slices.Contains(codeExecAbsentCodes, upperTrim(f.Code))
}
