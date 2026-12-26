package sap

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/failure"
)

const (
	mcpProtocolVersionHeader  = "MCP-Protocol-Version"
	mcpProtocolVersionValue   = "2025-06-18"
	mcpAcceptHeaderValue      = "application/json, text/event-stream"
	defaultMCPListPositiveTTL = 60 * time.Second
	defaultMCPListNegativeTTL = 10 * time.Second
	defaultMCPListHTTPTimeout = 5 * time.Second
	defaultMCPCacheMaxEntries = 64
	mcpMaxErrorMessageRunes   = 2000
)

var (
	mcpBasicTokenRe           = regexp.MustCompile(`(?i)\bBasic\s+[A-Za-z0-9+/=]{4,}`)
	mcpBearerTokenRe          = regexp.MustCompile(`(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{4,}`)
	vrsdClassParts            = []string{"CPUB", "CPRO", "CPRI", "CLSD"}
	versionTypeAliasKeys      = []string{"type", "objectType", "objtype", "objType", "OBJTYPE"}
	versionNameAliasKeys      = []string{"name", "objectName", "objname", "objName", "OBJNAME"}
	canonicalToLongObjectType = map[string]string{"CLAS": "CLASS", "PROG": "PROGRAM", "INTF": "INTERFACE", "INCL": "INCLUDE", "FUNC": "FUNCTION", "FUGR": "FUNCTION_GROUP"}
)

type (
	MCPPassthroughTool struct {
		Name        string         `json:"name"`
		Description string         `json:"description,omitempty"`
		InputSchema map[string]any `json:"inputSchema,omitempty"`
	}
	MCPPassthroughOption func(*MCPPassthroughClient)
	mcpCacheKey          struct{ baseURL, system, principalDigest string }
	mcpListCacheEntry    struct {
		tools     []MCPPassthroughTool
		negative  bool
		expiresAt time.Time
	}
	mcpRPCError struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Data    any    `json:"data,omitempty"`
	}
	mcpRPCResponse struct {
		JSONRPC string          `json:"jsonrpc"`
		ID      json.RawMessage `json:"id,omitempty"`
		Result  json.RawMessage `json:"result,omitempty"`
		Error   *mcpRPCError    `json:"error,omitempty"`
	}
	MCPPassthroughClient struct {
		client                                *http.Client
		positiveTTL, negativeTTL, listTimeout time.Duration
		now                                   func() time.Time
		onJoinInFlight                        func()
		mu                                    sync.Mutex
		entries                               map[mcpCacheKey]mcpListCacheEntry
		order                                 []mcpCacheKey
		inFlight                              map[mcpCacheKey]*inflightCall[[]MCPPassthroughTool]
		gen                                   uint64
	}
)

func WithMCPPositiveTTL(d time.Duration) MCPPassthroughOption {
	return func(c *MCPPassthroughClient) { c.positiveTTL = cmp.Or(max(0, d), c.positiveTTL) }
}
func WithMCPNegativeTTL(d time.Duration) MCPPassthroughOption {
	return func(c *MCPPassthroughClient) { c.negativeTTL = cmp.Or(max(0, d), c.negativeTTL) }
}
func WithMCPNow(fn func() time.Time) MCPPassthroughOption {
	return func(c *MCPPassthroughClient) {
		if fn != nil {
			c.now = fn
		}
	}
}
func newNoRedirectHTTPClient(timeout time.Duration) *http.Client {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.ReadBufferSize, tr.MaxIdleConns, tr.MaxIdleConnsPerHost, tr.MaxConnsPerHost = 32<<10, 16, 8, 8
	return &http.Client{Timeout: timeout, Transport: tr, CheckRedirect: func(*http.Request, []*http.Request) error { return errors.New("redirect rejected") }}
}
func NewMCPPassthroughClient(opts ...MCPPassthroughOption) *MCPPassthroughClient {
	c := &MCPPassthroughClient{
		client: newNoRedirectHTTPClient(0), positiveTTL: defaultMCPListPositiveTTL, negativeTTL: defaultMCPListNegativeTTL,
		listTimeout: defaultMCPListHTTPTimeout, now: time.Now, entries: map[mcpCacheKey]mcpListCacheEntry{}, inFlight: map[mcpCacheKey]*inflightCall[[]MCPPassthroughTool]{},
	}
	for _, opt := range opts {
		if opt != nil {
			opt(c)
		}
	}
	return c
}
func (c *MCPPassthroughClient) Close() {
	if c == nil {
		return
	}
	c.mu.Lock()
	clear(c.entries)
	c.order = nil
	c.gen++
	c.mu.Unlock()
	if c.client != nil {
		c.client.CloseIdleConnections()
	}
}
func (c *MCPPassthroughClient) InvalidateRoute(baseURL, system string) {
	if c == nil {
		return
	}
	nb, ns := normalizePoolBaseURL(baseURL), strings.TrimSpace(system)
	c.mu.Lock()
	defer c.mu.Unlock()
	c.gen++
	if nb == "" && ns == "" {
		clear(c.entries)
		c.order = nil
		return
	}
	c.order = slices.DeleteFunc(c.order, func(k mcpCacheKey) bool {
		if (nb == "" || k.baseURL == nb) && (ns == "" || k.system == ns) {
			delete(c.entries, k)
			return true
		}
		return false
	})
}

func cloneMCPTools(src []MCPPassthroughTool) []MCPPassthroughTool {
	if len(src) == 0 {
		return nil
	}
	out := make([]MCPPassthroughTool, len(src))
	for i, t := range src {
		out[i] = MCPPassthroughTool{t.Name, t.Description, cloneCacheObject(t.InputSchema)}
	}
	return out
}
func touchLRU[K comparable](order []K, key K, maxEntries int, onEvict func(K)) []K {
	if i := slices.Index(order, key); i >= 0 {
		order = slices.Delete(order, i, i+1)
	}
	for order = append(order, key); len(order) > maxEntries; order = order[1:] {
		if onEvict != nil {
			onEvict(order[0])
		}
	}
	return order
}
func mcpEndpointForSpec(spec ClientSpec) (mcpCacheKey, string, error) {
	baseURL, system := normalizePoolBaseURL(spec.BaseURL), strings.TrimSpace(spec.System)
	if baseURL == "" || system == "" || spec.User == "" || spec.Password == "" {
		return mcpCacheKey{}, "", errors.New("SAP BaseURL, System and credentials are required")
	}
	sum := sha256.Sum256([]byte(upperTrim(spec.User)))
	return mcpCacheKey{baseURL, system, hex.EncodeToString(sum[:])}, baseURL + "/mcp/" + url.PathEscape(system), nil
}
func buildMCPRedactor(spec ClientSpec) func(string) string {
	sapRed, diagRed := newRedactor(buildAuthSecrets(spec.User, spec.Password, "")), diagnostics.CredentialRedactor(diagnostics.Credentials{User: spec.User, Password: spec.Password})
	return func(text string) string {
		if text == "" {
			return ""
		}
		return truncateRunes(strings.TrimSpace(mcpBearerTokenRe.ReplaceAllString(mcpBasicTokenRe.ReplaceAllString(diagRed(sapRed.redact(text)), "[redacted]"), "[redacted]")), mcpMaxErrorMessageRunes)
	}
}
func mcpToolErr(code string, retry failure.RetryPolicy, msg string, details Object, cause error) *ToolError {
	if details == nil {
		details = Object{}
	}
	details["mutationMayHaveOccurred"] = false
	return &ToolError{Code: code, Phase: "mcp_passthrough", Effect: failure.EffectNone, Retry: retry, Message: msg, Details: details, cause: cause}
}
func withSpecTimeout(ctx context.Context, d time.Duration) (context.Context, context.CancelFunc) {
	if _, ok := ctx.Deadline(); ok {
		return ctx, func() {}
	}
	return context.WithTimeout(ctx, cmp.Or(d, defaultClientTimeout))
}

func (c *MCPPassthroughClient) ListTools(ctx context.Context, spec ClientSpec) []MCPPassthroughTool {
	key, endpointURL, err := mcpEndpointForSpec(spec)
	if c == nil || ctx.Err() != nil || err != nil {
		return nil
	}
	for {
		c.mu.Lock()
		if entry, ok := c.entries[key]; ok && c.now().Before(entry.expiresAt) {
			tools := cloneMCPTools(entry.tools)
			c.mu.Unlock()
			return tools
		}
		if f, ok := c.inFlight[key]; ok {
			onJoin := c.onJoinInFlight
			c.mu.Unlock()
			if onJoin != nil {
				onJoin()
			}
			select {
			case <-f.done:
				if f.err != nil && ctx.Err() == nil && errors.Is(f.err, context.Canceled) {
					continue
				}
				return cloneMCPTools(f.val)
			case <-ctx.Done():
				return nil
			}
		}
		f, startGen := &inflightCall[[]MCPPassthroughTool]{done: make(chan struct{})}, c.gen
		c.inFlight[key] = f
		c.mu.Unlock()
		timeout := c.listTimeout
		if spec.Timeout > 0 && spec.Timeout < timeout {
			timeout = spec.Timeout
		}
		reqCtx, cancel := context.WithTimeout(ctx, timeout)
		tools, fetchErr := c.fetchToolsList(reqCtx, spec, endpointURL)
		cancel()
		c.mu.Lock()
		f.val, f.err = tools, fetchErr
		if c.inFlight[key] == f {
			delete(c.inFlight, key)
		}
		if c.gen == startGen && ctx.Err() == nil {
			ent := mcpListCacheEntry{negative: true, expiresAt: c.now().Add(c.negativeTTL)}
			if fetchErr == nil {
				ent = mcpListCacheEntry{tools: cloneMCPTools(tools), expiresAt: c.now().Add(c.positiveTTL)}
			}
			c.entries[key] = ent
			c.order = touchLRU(c.order, key, defaultMCPCacheMaxEntries, func(evict mcpCacheKey) { delete(c.entries, evict) })
		}
		close(f.done)
		c.mu.Unlock()
		if fetchErr != nil {
			return nil
		}
		return cloneMCPTools(tools)
	}
}
func (c *MCPPassthroughClient) fetchToolsList(ctx context.Context, spec ClientSpec, endpointURL string) ([]MCPPassthroughTool, error) {
	redact := buildMCPRedactor(spec)
	rpcResp, err := c.postJSONRPC(ctx, spec, endpointURL, 1, "tools/list", map[string]any{}, redact)
	if err != nil {
		return nil, err
	}
	if rpcResp.Error != nil {
		return nil, errors.New(redact(cmp.Or(strings.TrimSpace(rpcResp.Error.Message), fmt.Sprintf("SAP MCP tools/list error %d", rpcResp.Error.Code))))
	}
	var parsed struct {
		Tools []MCPPassthroughTool `json:"tools"`
	}
	if len(bytes.TrimSpace(rpcResp.Result)) > 0 && json.Unmarshal(rpcResp.Result, &parsed) != nil {
		return nil, errors.New("SAP MCP tools/list returned invalid JSON payload")
	}
	return parsed.Tools, nil
}
func (c *MCPPassthroughClient) CallTool(ctx context.Context, spec ClientSpec, upstreamName string, args map[string]any) (any, error) {
	upstreamName = strings.TrimSpace(upstreamName)
	if c == nil || upstreamName == "" {
		return nil, errors.New("SAP MCP passthrough client and tool name are required")
	}
	_, endpointURL, err := mcpEndpointForSpec(spec)
	if err = cmp.Or(err, ctx.Err()); err != nil {
		return nil, err
	}
	advertised := c.ListTools(ctx, spec)
	idx := slices.IndexFunc(advertised, func(t MCPPassthroughTool) bool { return t.Name == upstreamName })
	if idx < 0 {
		return nil, mcpToolErr("SAP_MCP_TOOL_UNSUPPORTED", failure.RetryNone, fmt.Sprintf("Tool sap_%s is not advertised by SAP MCP endpoint for system %s", upstreamName, strings.TrimSpace(spec.System)), Object{"upstreamTool": upstreamName}, nil)
	}
	if args == nil {
		args = map[string]any{}
	}
	if upstreamName == "get_object_versions" {
		return c.callGetObjectVersions(ctx, spec, endpointURL, advertised[idx], args)
	}
	return c.callUpstreamTool(ctx, spec, endpointURL, upstreamName, args)
}
func (c *MCPPassthroughClient) callUpstreamTool(ctx context.Context, spec ClientSpec, endpointURL, upstreamName string, args map[string]any) (any, error) {
	if args == nil {
		args = map[string]any{}
	}
	callCtx, cancel := withSpecTimeout(ctx, spec.Timeout)
	defer cancel()
	redact := buildMCPRedactor(spec)
	rpcResp, err := c.postJSONRPC(callCtx, spec, endpointURL, 2, "tools/call", map[string]any{"name": upstreamName, "arguments": args}, redact)
	if err != nil {
		return nil, err
	}
	if rpcResp.Error != nil {
		return nil, classifyUpstreamMCPError(redact(cmp.Or(strings.TrimSpace(rpcResp.Error.Message), fmt.Sprintf("SAP MCP JSON-RPC error %d", rpcResp.Error.Code))), rpcResp.Error.Code)
	}
	return decodeMCPCallResult(rpcResp.Result, redact)
}
func (c *MCPPassthroughClient) postJSONRPC(ctx context.Context, spec ClientSpec, endpointURL string, id int, method string, params map[string]any, redact func(string) string) (*mcpRPCResponse, error) {
	encoded, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params})
	if err != nil {
		return nil, errors.New(redact(err.Error()))
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpointURL, bytes.NewReader(encoded))
	if err != nil {
		return nil, errors.New(redact(err.Error()))
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", mcpAcceptHeaderValue)
	req.Header.Set(mcpProtocolVersionHeader, mcpProtocolVersionValue)
	req.Header.Set("Authorization", basicAuthHeader(spec.User, spec.Password))
	setClientHeaders(req)
	resp, err := c.client.Do(req)
	if err != nil {
		return nil, mcpToolErr(condStr(ctx.Err() != nil, "CANCELLED", "NETWORK_ERROR"), map[bool]failure.RetryPolicy{true: failure.RetryNone, false: failure.RetrySafe}[ctx.Err() != nil], redact(fmt.Sprintf("SAP MCP request failed: %v", err)), nil, err)
	}
	defer resp.Body.Close()
	data, tooLarge, err := readBoundedBody(resp.Body, maxResponseBytes)
	if err != nil {
		return nil, mcpToolErr("NETWORK_ERROR", failure.RetrySafe, redact(fmt.Sprintf("SAP MCP response read failed: %v", err)), nil, err)
	}
	if tooLarge {
		return nil, mcpToolErr("RESPONSE_TOO_LARGE", failure.RetryNone, fmt.Sprintf("SAP MCP response exceeded the %d-byte adapter limit", maxResponseBytes), Object{"limitBytes": maxResponseBytes}, nil)
	}
	ct := resp.Header.Get("Content-Type")
	if resp.StatusCode != http.StatusOK {
		msg := fmt.Sprintf("SAP MCP endpoint returned HTTP %d", resp.StatusCode)
		if detail := extractMCPErrorDetail(ct, data); detail != "" {
			msg += ": " + detail
		}
		httpCode := fmt.Sprintf("HTTP_%d", resp.StatusCode)
		_, retry := failure.ClassifyCode(httpCode, failure.EffectNone, "mcp_passthrough")
		return nil, mcpToolErr(httpCode, retry, redact(msg), Object{"status": resp.StatusCode}, nil)
	}
	rpcResp, err := parseMCPHTTPResponse(ct, data, id)
	if err != nil {
		return nil, errors.New(redact(err.Error()))
	}
	return rpcResp, nil
}
func parseMCPHTTPResponse(contentType string, data []byte, expectedID int) (*mcpRPCResponse, error) {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 {
		return nil, errors.New("SAP MCP endpoint returned an empty response")
	}
	s := string(trimmed)
	if strings.Contains(strings.ToLower(contentType), "text/event-stream") ||
		(trimmed[0] != '{' && (strings.HasPrefix(s, "data:") || strings.HasPrefix(s, "event:") || strings.HasPrefix(s, "id:") || strings.HasPrefix(s, ":") || strings.Contains(s, "\ndata:") || strings.Contains(s, "\r\ndata:"))) {
		scanner := bufio.NewScanner(bytes.NewReader(trimmed))
		scanner.Buffer(make([]byte, 0, 64*1024), maxResponseBytes+1024)
		var dataLines []string
		var candidate *mcpRPCResponse
		wantID := fmt.Sprintf("%d", expectedID)
		flush := func() *mcpRPCResponse {
			if len(dataLines) == 0 {
				return nil
			}
			payload := strings.TrimSpace(strings.Join(dataLines, "\n"))
			dataLines = dataLines[:0]
			var frame mcpRPCResponse
			if payload == "" || json.Unmarshal([]byte(payload), &frame) != nil || (frame.Error == nil && len(bytes.TrimSpace(frame.Result)) == 0) {
				return nil
			}
			if expectedID > 0 && string(bytes.TrimSpace(frame.ID)) == wantID {
				return &frame
			}
			if candidate == nil {
				cp := frame
				candidate = &cp
			}
			return nil
		}
		for scanner.Scan() {
			if line := strings.TrimSuffix(scanner.Text(), "\r"); line == "" {
				if m := flush(); m != nil {
					return m, nil
				}
			} else if val, ok := strings.CutPrefix(line, "data:"); ok {
				dataLines = append(dataLines, strings.TrimPrefix(val, " "))
			}
		}
		if m := cmp.Or(flush(), candidate); m != nil {
			return m, nil
		}
		return nil, errors.New("SAP MCP SSE response did not contain a JSON-RPC result or error frame")
	}
	var resp mcpRPCResponse
	if err := json.Unmarshal(trimmed, &resp); err != nil {
		return nil, fmt.Errorf("SAP MCP endpoint returned invalid JSON-RPC response: %w", err)
	}
	if resp.Error == nil && len(bytes.TrimSpace(resp.Result)) == 0 {
		return nil, errors.New("SAP MCP JSON-RPC response missing result and error")
	}
	return &resp, nil
}
func extractMCPErrorDetail(contentType string, data []byte) string {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 {
		return ""
	}
	if rpcResp, err := parseMCPHTTPResponse(contentType, trimmed, 0); err == nil && rpcResp.Error != nil && strings.TrimSpace(rpcResp.Error.Message) != "" {
		return strings.TrimSpace(rpcResp.Error.Message)
	}
	var o map[string]any
	if json.Unmarshal(trimmed, &o) == nil {
		if detail := firstNonEmptyStr(o, "detail", "message", "error", "title"); detail != "" {
			return detail
		}
	}
	if text := strings.TrimSpace(string(trimmed)); text != "" && !strings.HasPrefix(text, "<") {
		return text
	}
	return ""
}
func decodeMCPJSON(r io.Reader) (any, bool) {
	dec := json.NewDecoder(r)
	dec.UseNumber()
	var parsed, extra any
	return parsed, dec.Decode(&parsed) == nil && errors.Is(dec.Decode(&extra), io.EOF)
}
func decodeMCPCallResult(raw json.RawMessage, redact func(string) string) (any, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return map[string]any{"ok": true}, nil
	}
	var res struct {
		Content           []struct{ Type, Text string } `json:"content"`
		StructuredContent json.RawMessage               `json:"structuredContent"`
		IsError           bool                          `json:"isError"`
	}
	if err := json.Unmarshal(trimmed, &res); err != nil {
		return nil, errors.New(redact(fmt.Sprintf("SAP MCP tools/call returned invalid result: %v", err)))
	}
	var parts []string
	for _, b := range res.Content {
		if b.Text != "" {
			parts = append(parts, b.Text)
		}
	}
	text := strings.Join(parts, "\n")
	if res.IsError {
		return nil, classifyUpstreamMCPError(redact(cmp.Or(strings.TrimSpace(text), "SAP MCP tool execution failed")), 0)
	}
	if sc := bytes.TrimSpace(res.StructuredContent); len(sc) > 0 && !bytes.Equal(sc, []byte("null")) {
		if parsed, ok := decodeMCPJSON(bytes.NewReader(sc)); ok {
			if o, ok := parsed.(map[string]any); ok && len(o) > 0 {
				return o, nil
			}
		}
	}
	if tt := strings.TrimSpace(text); tt == "" {
		return map[string]any{"ok": true}, nil
	} else if strings.HasPrefix(tt, "{") || strings.HasPrefix(tt, "[") {
		if parsed, ok := decodeMCPJSON(strings.NewReader(tt)); ok {
			switch parsed.(type) {
			case map[string]any, []any:
				return parsed, nil
			}
		}
	}
	return map[string]any{"text": text}, nil
}

func extractStringSlice(raw any) []string {
	if s, ok := raw.([]string); ok {
		return s
	}
	arr, ok := raw.([]any)
	if !ok {
		return nil
	}
	out := make([]string, 0, len(arr))
	for _, item := range arr {
		if s, ok := item.(string); ok {
			out = append(out, s)
		}
	}
	return out
}
func isNoEntryError(err error) bool {
	return err != nil && (failure.HasCode(err, "NO_ENTRY") || failure.HasCode(err, "VERSION_NOT_FOUND"))
}
func containsNoEntrySignal(text string) bool {
	u := upperTrim(text)
	return u != "" && slices.ContainsFunc([]string{"NO_ENTRY", "NO ENTRY", "VERSION_NOT_FOUND", "NO VERSIONS FOUND"}, func(tok string) bool { return strings.Contains(u, tok) })
}
func classifyUpstreamMCPError(sanitizedMsg string, rpcCode int) *ToolError {
	lower, code := lowerTrim(sanitizedMsg), "SAP_MCP_PASSTHROUGH_ERROR"
	if containsNoEntrySignal(sanitizedMsg) {
		code = "NO_ENTRY"
	} else if rpcCode == -32601 || slices.ContainsFunc([]string{"not advertised", "write-tools-enabled", "not supported", "disabled", "tool not found", "unknown tool"}, func(tok string) bool { return strings.Contains(lower, tok) }) {
		code = "SAP_MCP_TOOL_UNSUPPORTED"
	}
	return mcpToolErr(code, failure.RetryNone, sanitizedMsg, nil, nil)
}
func isVersionsNoEntryOrEmpty(res any) bool {
	switch v := res.(type) {
	case nil:
		return true
	case []any:
		return len(v) == 0
	case map[string]any:
		for _, k := range []string{"error", "code", "status", "message", "text"} {
			if containsNoEntrySignal(str(v, k)) {
				return true
			}
		}
		for _, k := range []string{"versions", "entries", "items"} {
			if arr, ok := v[k].([]any); ok {
				return len(arr) == 0
			}
		}
	}
	return false
}
func resolveMCPParamKey(schema map[string]any, fallback string, candidates ...string) string {
	props, _ := schema["properties"].(map[string]any)
	for _, exact := range []bool{true, false} {
		for _, cand := range candidates {
			for k := range props {
				if (exact && k == cand) || (!exact && strings.EqualFold(k, cand)) {
					return k
				}
			}
		}
	}
	return fallback
}

func (c *MCPPassthroughClient) callGetObjectVersions(ctx context.Context, spec ClientSpec, endpointURL string, tool MCPPassthroughTool, args map[string]any) (any, error) {
	rawType, rawName := firstNonEmptyStr(args, versionTypeAliasKeys...), firstNonEmptyStr(args, versionNameAliasKeys...)
	typeKey := resolveMCPParamKey(tool.InputSchema, "objectType", "objectType", "objtype", "objType", "type")
	nameKey := resolveMCPParamKey(tool.InputSchema, "objectName", "objectName", "objname", "objName", "name")
	mapped, canonicalType, normName := cloneCacheObject(args), "", ""
	if rawType != "" || rawName != "" {
		canonicalType, normName = NormalizeATCObjectType(rawType), upperTrim(rawName)
		if mapped == nil {
			mapped = make(map[string]any, 2)
		}
		for _, k := range slices.Concat(versionTypeAliasKeys, versionNameAliasKeys) {
			delete(mapped, k)
		}
		adapted := canonicalType
		if pdef := obj(obj(tool.InputSchema, "properties"), typeKey); pdef != nil {
			for _, target := range []string{canonicalType, canonicalToLongObjectType[canonicalType]} {
				if idx := slices.IndexFunc(extractStringSlice(pdef["enum"]), func(v string) bool { return target != "" && strings.EqualFold(v, target) }); idx >= 0 {
					adapted = extractStringSlice(pdef["enum"])[idx]
					break
				}
			}
		}
		setNonEmpty(mapped, typeKey, adapted)
		setNonEmpty(mapped, nameKey, normName)
	}
	res, err := c.callUpstreamTool(ctx, spec, endpointURL, "get_object_versions", mapped)
	if canonicalType != "CLAS" || normName == "" || (err == nil && !isVersionsNoEntryOrEmpty(res)) || (err != nil && !isNoEntryError(err)) {
		return res, err
	}
	results := make([][]any, len(vrsdClassParts))
	runBounded(ctx, len(vrsdClassParts), len(vrsdClassParts), func(idx int) {
		partArgs := cloneCacheObject(mapped)
		if partArgs == nil {
			partArgs = Object{}
		}
		partArgs[typeKey], partArgs[nameKey] = vrsdClassParts[idx], normName
		if r, e := c.callUpstreamTool(ctx, spec, endpointURL, "get_object_versions", partArgs); e == nil && !isVersionsNoEntryOrEmpty(r) {
			if arr, ok := r.([]any); ok {
				results[idx] = arr
			} else if m, ok := r.(map[string]any); ok {
				for _, k := range []string{"versions", "entries", "items"} {
					if arr, ok := m[k].([]any); ok {
						results[idx] = arr
						break
					}
				}
			}
		}
	})
	var aggregated []any
	var partsWithVersions []string
	for idx, items := range results {
		if len(items) == 0 {
			continue
		}
		part := vrsdClassParts[idx]
		partsWithVersions = append(partsWithVersions, part)
		for _, item := range items {
			if m, ok := item.(map[string]any); ok {
				cp := cloneCacheObject(m)
				setIf(cp, cp["partType"] == nil, "partType", part)
				setIf(cp, cp["objectType"] == nil, "objectType", part)
				aggregated = append(aggregated, cp)
			} else {
				aggregated = append(aggregated, item)
			}
		}
	}
	if len(aggregated) > 0 {
		sortVersionItemsNewestFirst(aggregated)
		return map[string]any{"objectType": "CLAS", "objectName": normName, "type": "CLAS", "name": normName, "source": "vrsd_class_parts", "queriedParts": slices.Clone(vrsdClassParts), "partsWithVersions": partsWithVersions, "versions": aggregated, "versionCount": len(aggregated)}, nil
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if fallbackRes, ok := c.fetchClassHistoryRESTFallback(ctx, spec, normName); ok {
		return fallbackRes, nil
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	return res, err
}

func sortVersionItemsNewestFirst(items []any) {
	if len(items) < 2 {
		return
	}
	type indexed struct {
		item any
		key  string
	}
	wrapped, hasKey := make([]indexed, len(items)), false
	for i, item := range items {
		m, _ := item.(map[string]any)
		raw := firstNonEmptyStr(m, "at", "timestamp", "changedAt")
		if raw == "" {
			if d := firstNonEmptyStr(m, "datum", "DATUM", "date", "DATE"); d != "" {
				raw = d + firstNonEmptyStr(m, "zeit", "ZEIT", "time", "TIME")
			}
		}
		var b strings.Builder
		for j := range len(raw) {
			if raw[j] >= '0' && raw[j] <= '9' {
				b.WriteByte(raw[j])
			}
		}
		k := b.String()
		hasKey, wrapped[i] = hasKey || k != "", indexed{item, k}
	}
	if !hasKey {
		return
	}
	sort.SliceStable(wrapped, func(i, j int) bool { return wrapped[i].key > wrapped[j].key })
	for i := range wrapped {
		items[i] = wrapped[i].item
	}
}
func (c *MCPPassthroughClient) fetchClassHistoryRESTFallback(ctx context.Context, spec ClientSpec, className string) (map[string]any, bool) {
	baseURL := normalizePoolBaseURL(spec.BaseURL)
	if baseURL == "" || className == "" {
		return nil, false
	}
	reqCtx, cancel := withSpecTimeout(ctx, spec.Timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, baseURL+"/api/ide/history/CLASS/"+url.PathEscape(className)+"?offset=0&limit=50", nil)
	if err != nil {
		return nil, false
	}
	req.Header.Set("Authorization", basicAuthHeader(spec.User, spec.Password))
	req.Header.Set("Accept", "application/json")
	setClientHeaders(req)
	if sys := strings.TrimSpace(spec.System); sys != "" {
		req.Header.Set("X-SAP-System", sys)
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return nil, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		return nil, false
	}
	data, tooLarge, err := readBoundedBody(resp.Body, maxResponseBytes)
	var parsed struct {
		Total   int `json:"total"`
		Moments []struct {
			At, Trkorr, Text, Author string
			Parts                    []string
			WholeObject              bool
		} `json:"moments"`
	}
	if err != nil || tooLarge || json.Unmarshal(data, &parsed) != nil || len(parsed.Moments) == 0 {
		return nil, false
	}
	versions := make([]any, 0, len(parsed.Moments))
	for i, m := range parsed.Moments {
		entry := map[string]any{"version": len(parsed.Moments) - i, "at": m.At, "trkorr": m.Trkorr, "transport": m.Trkorr, "author": m.Author, "text": m.Text, "parts": m.Parts, "wholeObject": m.WholeObject}
		if len(m.At) == 14 {
			entry["date"], entry["time"] = m.At[0:4]+"-"+m.At[4:6]+"-"+m.At[6:8], m.At[8:10]+":"+m.At[10:12]+":"+m.At[12:14]
		}
		versions = append(versions, entry)
	}
	return map[string]any{"objectType": "CLAS", "objectName": className, "type": "CLAS", "name": className, "source": "ide_history_fallback", "total": max(parsed.Total, len(versions)), "versions": versions, "versionCount": len(versions)}, true
}
