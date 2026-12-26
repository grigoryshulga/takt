package engine

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/operations"
	"sap-ade-sidecar/internal/sap"
	"sap-ade-sidecar/internal/views"
)

const (
	defaultSAPHTTPTimeout     = 120 * time.Second
	defaultSAPTimeoutCacheTTL = 5 * time.Second
)

var (
	defaultBridgeRetry503BaseDelay  time.Duration
	defaultBridgeReadbackRetryDelay time.Duration
)

type SAPBridge struct {
	pool               *sap.ClientPool
	catalog            *sap.CatalogCache
	passthrough        *sap.MCPPassthroughClient
	importHistory      *importHistoryCache
	timeoutMsFunc      func(context.Context) int
	retry503BaseDelay  atomic.Int64
	readbackRetryDelay atomic.Int64
	timeoutMu          sync.Mutex
	timeoutCached      int
	timeoutExpires     time.Time
}

func (b *SAPBridge) SetDefaultTimeoutFunc(fn func(context.Context) int) {
	b.timeoutMu.Lock()
	b.timeoutMsFunc, b.timeoutCached, b.timeoutExpires = fn, 0, time.Time{}
	b.timeoutMu.Unlock()
}

func (b *SAPBridge) InvalidateTimeoutCache() {
	b.timeoutMu.Lock()
	b.timeoutCached, b.timeoutExpires = 0, time.Time{}
	b.timeoutMu.Unlock()
}

func (b *SAPBridge) resolveTimeoutMs(ctx context.Context) int {
	b.timeoutMu.Lock()
	fn := b.timeoutMsFunc
	if b.timeoutCached > 0 && time.Now().Before(b.timeoutExpires) {
		ms := b.timeoutCached
		b.timeoutMu.Unlock()
		return ms
	}
	b.timeoutMu.Unlock()
	if fn == nil {
		return 0
	}
	if ms := fn(ctx); ms > 0 {
		b.timeoutMu.Lock()
		b.timeoutCached, b.timeoutExpires = ms, time.Now().Add(defaultSAPTimeoutCacheTTL)
		b.timeoutMu.Unlock()
		return ms
	}
	return 0
}

func NewSAPBridge(pool *sap.ClientPool) *SAPBridge {
	if pool == nil {
		pool = sap.NewClientPool()
	}
	b := &SAPBridge{
		pool: pool, catalog: sap.NewCatalogCache(),
		passthrough: sap.NewMCPPassthroughClient(), importHistory: newImportHistoryCache(),
	}
	if defaultBridgeRetry503BaseDelay > 0 {
		b.retry503BaseDelay.Store(int64(defaultBridgeRetry503BaseDelay))
	}
	if defaultBridgeReadbackRetryDelay > 0 {
		b.readbackRetryDelay.Store(int64(defaultBridgeReadbackRetryDelay))
	}
	return b
}

func (b *SAPBridge) applyRetryDelays(spec *sap.ClientSpec) {
	if b == nil || spec == nil {
		return
	}
	if spec.Retry503BaseDelay <= 0 {
		if d := time.Duration(b.retry503BaseDelay.Load()); d > 0 {
			spec.Retry503BaseDelay = d
		}
	}
	if spec.ReadbackRetryDelay <= 0 {
		if d := time.Duration(b.readbackRetryDelay.Load()); d > 0 {
			spec.ReadbackRetryDelay = d
		}
	}
}

func (b *SAPBridge) Pool() *sap.ClientPool                  { return b.pool }
func (b *SAPBridge) Passthrough() *sap.MCPPassthroughClient { return b.passthrough }
func (b *SAPBridge) Catalog(ctx context.Context, baseURL string, refresh bool) ([]sap.CatalogSystem, error) {
	return b.catalog.Lookup(ctx, baseURL, refresh)
}

func (b *SAPBridge) Close() error {
	b.catalog.Clear("")
	if b.passthrough != nil {
		b.passthrough.Close()
	}
	if b.importHistory != nil {
		b.importHistory.close()
	}
	if b.pool != nil {
		return b.pool.Close()
	}
	return nil
}

func (b *SAPBridge) InvalidateRoute(baseURL, system, client string) {
	if b.pool != nil {
		b.pool.InvalidateRoute(baseURL, system, client)
	}
	b.invalidateNonPoolRouteCaches(baseURL, system)
}

func (b *SAPBridge) InvalidateRouteCaches(baseURL, system, client string) {
	if b == nil {
		return
	}
	if b.pool != nil {
		b.pool.InvalidateUnprofiledRoute(baseURL, system, client)
	}
	b.invalidateNonPoolRouteCaches(baseURL, system)
}

func (b *SAPBridge) invalidateNonPoolRouteCaches(baseURL, system string) {
	if b.passthrough != nil {
		b.passthrough.InvalidateRoute(baseURL, system)
	}
	if b.importHistory != nil {
		b.importHistory.invalidateRoute(baseURL, system)
	}
	b.catalog.Clear(baseURL)
}

func (b *SAPBridge) InvalidateProfile(profileID string) {
	if b != nil && b.pool != nil {
		b.pool.InvalidateProfile(profileID)
	}
}

func (b *SAPBridge) InvalidateProfileEnv(profileID, env string) {
	if b != nil && b.pool != nil {
		b.pool.InvalidateProfileEnv(profileID, env)
	}
}

func (b *SAPBridge) InvalidatePrincipal(principal string) {
	if b != nil && b.pool != nil {
		b.pool.InvalidatePrincipal(principal)
	}
}

func (b *SAPBridge) ToolDefs() []operations.ToolDef {
	cat := sap.ToolCatalog()
	out := make([]operations.ToolDef, len(cat))
	for i, item := range cat {
		out[i] = operations.ToolDef{Name: item.Name, Description: item.Description, InputSchema: item.InputSchema, Annotations: item.Annotations}
	}
	return out
}

func (b *SAPBridge) Run(ctx context.Context, opCtx *operations.WorkspaceContext, mutation string, opts operations.SessionOptions, fn func(context.Context, *operations.Session) (any, error)) (any, error) {
	if opCtx == nil || opCtx.Profile == nil {
		return nil, errors.New(msgThreadProfileNotBound)
	}
	if mutation != "" {
		if err := policy.AssertLandscapeWriteAllowed(policy.ResolveSapEnvironment(opProfileToPolicyInfo(opCtx.Profile)), mutation); err != nil {
			return nil, err
		}
	}
	spec, creds, err := clientSpecFromOpProfile(opCtx.Profile, b.resolveTimeoutMs(ctx))
	if err != nil {
		return nil, err
	}
	b.applyRetryDelays(&spec)
	principal := operations.SapPrincipalDigest(spec.User)
	if opts.BindPrincipal && principal == "" {
		return nil, &operations.SAPError{SAPCode: "SAP_PRINCIPAL_MISMATCH", Message: firstNonEmptyStr(diagnostics.ErrorMessage("SAP_PRINCIPAL_MISMATCH"), "SAP principal mismatch.")}
	}
	redact := diagnostics.CredentialRedactor(creds)

	var (
		wf      *sap.Workflow
		release func()
	)
	if mutation != "" {
		wf, release, err = b.pool.AcquireWriteLease(spec)
	} else {
		wf, release, err = b.pool.AcquireReadLease(spec)
	}
	if err != nil {
		return nil, &operations.SAPError{Message: redact(err.Error())}
	}
	defer release()

	readOnlyWf := wf
	if mutation != "" {
		ro, roRelease, roErr := b.pool.AcquireReadLease(spec)
		if roErr != nil {
			return nil, &operations.SAPError{Message: redact(roErr.Error())}
		}
		defer roRelease()
		readOnlyWf = ro
	}

	sess := &operations.Session{
		Call: func(callCtx context.Context, name string, args map[string]any, boundary ...func(context.Context) error) (any, error) {
			targetWf := readOnlyWf
			if isSAPMutationTool(name) {
				if mutation == "" || name != mutation {
					return nil, operations.NewPreMutationError("WRITE_DISABLED", fmt.Sprintf("Операция %s не разрешена в текущей сессии SAP.", name))
				}
				for _, bFn := range boundary {
					if bFn != nil {
						if err := bFn(callCtx); err != nil {
							return nil, operations.EnsurePreMutationError(err)
						}
					}
				}
				targetWf = wf
			}
			res, isErr, err := sap.InvokeToolInMemory(callCtx, targetWf, name, args)
			if err != nil {
				return nil, &operations.SAPError{Message: redact(err.Error()), Cause: err}
			}
			if isErr {
				return nil, sapErrorFromEnvelope(res, redact)
			}
			return res, nil
		},
		List: func(_ context.Context) ([]operations.ToolDef, error) { return b.ToolDefs(), nil },
		PrefetchOccupancies: func(pctx context.Context, targets []map[string]any) (context.Context, error) {
			if len(targets) < 2 || readOnlyWf == nil {
				return pctx, nil
			}
			sapTargets := make([]sap.Target, 0, len(targets))
			for _, t := range targets {
				typ, nam := strings.ToUpper(strings.TrimSpace(strFromMap(t, "type"))), strings.ToUpper(strings.TrimSpace(strFromMap(t, "name")))
				if typ != "" && nam != "" {
					sapTargets = append(sapTargets, sap.Target{Type: typ, Name: nam})
				}
			}
			if len(sapTargets) < 2 {
				return pctx, nil
			}
			if occMap, err := readOnlyWf.Occupancies(pctx, sapTargets); err == nil {
				return sap.WithPrefetchedOccupancies(pctx, occMap), nil
			}
			return pctx, nil
		},
		CheckOperationSupport: func(cctx context.Context, operation, transport string) error {
			if readOnlyWf == nil {
				return nil
			}
			if err := readOnlyWf.CheckOperationSupport(cctx, operation, transport); err != nil {
				return sapErrorFromEnvelope(sap.ErrorResult(err), redact)
			}
			return nil
		},
		Principal: principal, RedactText: redact, HasCredentialText: diagnostics.CredentialTextGuard(creds),
	}
	return fn(ctx, sess)
}

func (b *SAPBridge) withViewReadLease(ctx context.Context, profile views.Profile, checkEnvTool string, applyDefaultTimeout bool, wrapAcquire func(string) error, fn func(*sap.Workflow, func(string) string) (any, error)) (any, error) {
	spec, creds, err := clientSpecFromViewProfile(profile)
	if err != nil {
		return nil, err
	}
	b.applyRetryDelays(&spec)
	if applyDefaultTimeout {
		if ms := b.resolveTimeoutMs(ctx); ms > 0 {
			spec.Timeout = time.Duration(ms) * time.Millisecond
		}
	}
	if checkEnvTool != "" && !policy.IsValidEnvironment(spec.Env) {
		return nil, policy.NewLandscapeEnvUnknownError(profile.ID, checkEnvTool)
	}
	redact := diagnostics.CredentialRedactor(creds)
	wf, release, err := b.pool.AcquireReadLease(spec)
	if err != nil {
		return nil, wrapAcquire(redact(err.Error()))
	}
	defer release()
	return fn(wf, redact)
}

func viewsSAPErrorFromEnvelope(val any, redact func(string) string) *views.SAPError {
	se := sapErrorFromEnvelope(val, redact)
	msg := se.Message
	if next, _ := se.Details["nextAction"].(string); next != "" && !strings.Contains(msg, next) {
		msg += " Next action: " + next
	}
	return &views.SAPError{SAPCode: se.SAPCode, Message: msg, Phase: se.Phase, Effect: se.Effect, Retry: se.Retry, Cause: se}
}

func (b *SAPBridge) ReadTool(ctx context.Context, profile views.Profile, tool string, args map[string]any) (map[string]any, error) {
	if isSAPMutationTool(tool) {
		return nil, &views.SAPError{SAPCode: "WRITE_DISABLED", Message: fmt.Sprintf("Операция %s запрещена в режиме чтения.", tool)}
	}
	raw, err := b.withViewReadLease(ctx, profile, tool, false, func(m string) error { return &views.SAPError{Message: m} }, func(wf *sap.Workflow, redact func(string) string) (any, error) {
		res, isErr, err := sap.InvokeToolInMemory(ctx, wf, tool, args)
		if err != nil {
			return nil, &views.SAPError{Message: redact(err.Error())}
		}
		if isErr {
			return nil, viewsSAPErrorFromEnvelope(res, redact)
		}
		if m, ok := res.(map[string]any); ok {
			return m, nil
		}
		return map[string]any{"data": res}, nil
	})
	if err != nil {
		return nil, err
	}
	m, _ := raw.(map[string]any)
	return m, nil
}

func (b *SAPBridge) callReadAnyWithPool(ctx context.Context, pool *sap.ClientPool, spec sap.ClientSpec, tool string, args map[string]any) (any, error) {
	if isSAPMutationTool(tool) {
		return nil, &operations.SAPError{SAPCode: "WRITE_DISABLED", Message: fmt.Sprintf("Операция %s запрещена в режиме чтения.", tool)}
	}
	if !policy.IsValidEnvironment(spec.Env) {
		return nil, policy.NewLandscapeEnvUnknownError("", tool)
	}
	b.applyRetryDelays(&spec)
	redact := diagnostics.CredentialRedactor(diagnostics.Credentials{User: spec.User, Password: spec.Password})
	wf, release, err := pool.AcquireReadLease(spec)
	if err != nil {
		return nil, &operations.SAPError{Message: redact(err.Error())}
	}
	defer release()
	res, isErr, err := sap.InvokeToolInMemory(ctx, wf, tool, args)
	if err != nil {
		return nil, &operations.SAPError{Message: redact(err.Error()), Cause: err}
	}
	if isErr {
		return nil, sapErrorFromEnvelope(res, redact)
	}
	if payloadErr := sapPayloadError(res, redact); payloadErr != nil {
		return nil, payloadErr
	}
	return res, nil
}

func (b *SAPBridge) TestConnection(ctx context.Context, spec sap.ClientSpec) error {
	env, ok := policy.NormalizeEnvironment(spec.Env)
	if !ok {
		return policy.NewLandscapeEnvUnknownError("", "sap.settingsTest")
	}
	spec.Env = string(env)
	probePool := sap.NewClientPool(sap.WithMaxEntries(1))
	defer func() { _ = probePool.Close() }()
	if _, err := b.callReadAnyWithPool(ctx, probePool, spec, "sap_connection_info", map[string]any{}); err != nil {
		return err
	}
	if env != policy.EnvDEV {
		_, err := b.callReadAnyWithPool(ctx, probePool, spec, "sap_bridge_status", map[string]any{})
		return err
	}
	_, err := b.callReadAnyWithPool(ctx, probePool, spec, "sap_list_transports", map[string]any{"status": "D"})
	return err
}

func sapPayloadError(val any, redact func(string) string) *operations.SAPError {
	m, ok := val.(map[string]any)
	if !ok || m == nil {
		return nil
	}
	if redact == nil {
		redact = func(s string) string { return s }
	}
	okVal, hasOK := m["ok"].(bool)
	isOKFalse := hasOK && !okVal
	isErrFlag := boolFromMap(m, "isError")
	status := intFromAny(m["status"])
	code, detail, msg := strings.TrimSpace(strFromMap(m, "code")), strings.TrimSpace(strFromMap(m, "detail")), strings.TrimSpace(strFromMap(m, "message"))

	var (
		errStr        string
		errMap        map[string]any
		hasErrorField bool
	)
	if errVal, hasErr := m["error"]; hasErr && errVal != nil {
		switch v := errVal.(type) {
		case string:
			if t := strings.TrimSpace(v); t != "" && !strings.EqualFold(t, "none") {
				errStr, hasErrorField = t, true
			}
		case map[string]any:
			if len(v) > 0 {
				errMap, hasErrorField = v, true
			}
		case bool:
			hasErrorField = v
		default:
			hasErrorField = true
		}
	}
	if !isOKFalse && !isErrFlag && status < 400 && !diagnostics.IsUnknownSystemError(m, msg) && !hasErrorField {
		return nil
	}
	if len(errMap) > 0 {
		return sapErrorFromEnvelope(m, redact)
	}
	sapCode := "HTTP_400"
	switch {
	case status >= 400:
		sapCode = fmt.Sprintf("HTTP_%d", status)
	case errStr != "" && !strings.ContainsAny(errStr, " \t\r\n"):
		sapCode = redact(errStr)
	case code != "":
		sapCode = redact(code)
	}
	fallback := "unknown error payload"
	if isOKFalse {
		fallback = "SAP вернул ok=false при проверке подключения."
	}
	redactedText := redact(firstNonEmptyStr(detail, msg, errStr, code, fallback))
	details := map[string]any{"mutationMayHaveOccurred": false}
	if status > 0 {
		details["status"] = status
	}
	setIfNonEmpty(details, "backendCode", firstNonEmptyStr(redact(code), redact(errStr)))
	setIfNonEmpty(details, "detail", redact(detail))
	setIfNonEmpty(details, "nextAction", diagnostics.ContextualNextAction(sapCode, details, redactedText))
	return &operations.SAPError{SAPCode: sapCode, Status: status, Message: "SAP REST request returned error: " + redactedText, Details: details}
}

func (b *SAPBridge) ListPassthroughTools(ctx context.Context, profile views.Profile) []sap.MCPPassthroughTool {
	if b == nil || b.passthrough == nil {
		return nil
	}
	spec, _, err := clientSpecFromViewProfile(profile)
	if err != nil {
		return nil
	}
	return b.passthrough.ListTools(ctx, spec)
}

func (b *SAPBridge) CallPassthroughTool(ctx context.Context, profile views.Profile, upstreamName string, args map[string]any) (any, error) {
	if b == nil || b.passthrough == nil {
		return nil, errors.New("SAP MCP passthrough client is not configured.")
	}
	spec, creds, err := clientSpecFromViewProfile(profile)
	if err != nil {
		return nil, err
	}
	if ms := b.resolveTimeoutMs(ctx); ms > 0 {
		spec.Timeout = time.Duration(ms) * time.Millisecond
	}
	redact := diagnostics.CredentialRedactor(creds)
	res, err := b.passthrough.CallTool(ctx, spec, upstreamName, args)
	if err != nil {
		sapCode, phase, eff, retry := "SAP_MCP_PASSTHROUGH_ERROR", "mcp_passthrough", failure.EffectNone, failure.RetryNone
		if f, ok := failure.As(err); ok && f != nil {
			sapCode, phase = firstNonEmptyStr(f.Code, sapCode), firstNonEmptyStr(f.Phase, phase)
			if f.Effect.IsValid() {
				eff = f.Effect
			}
			if f.Retry.IsValid() {
				retry = f.Retry
			}
		}
		mut := eff != failure.EffectNone
		return nil, &operations.SAPError{
			SAPCode: sapCode, Phase: phase, Effect: eff, Retry: retry,
			MutationMayHaveOccur: &mut, Message: redact(err.Error()), Cause: err,
		}
	}
	return res, nil
}

func (b *SAPBridge) callATCREST(ctx context.Context, profile views.Profile, fn func(*sap.Workflow) (any, error)) (any, error) {
	return b.withViewReadLease(ctx, profile, "", true, func(m string) error { return &operations.SAPError{Message: m} }, func(wf *sap.Workflow, redact func(string) string) (any, error) {
		res, err := fn(wf)
		if err != nil {
			return nil, &operations.SAPError{SAPCode: "SAP_ATC_UNAVAILABLE", Message: redact(err.Error()), Cause: err}
		}
		return res, nil
	})
}

func (b *SAPBridge) CallATCVariantsREST(ctx context.Context, profile views.Profile) (any, error) {
	return b.callATCREST(ctx, profile, func(wf *sap.Workflow) (any, error) { return wf.API.ListATCVariants(ctx) })
}

func (b *SAPBridge) CallATCCheckREST(ctx context.Context, profile views.Profile, scope sap.ATCScope, checkVariant string) (any, error) {
	return b.callATCREST(ctx, profile, func(wf *sap.Workflow) (any, error) { return wf.API.RunATCCheck(ctx, scope, checkVariant) })
}

func isSAPMutationTool(name string) bool {
	for _, t := range sap.ToolCatalog() {
		if t.Name == name {
			return t.Mutation
		}
	}
	return false
}

func sapErrorFromEnvelope(val any, redact func(string) string) *operations.SAPError {
	if redact == nil {
		redact = func(s string) string { return s }
	}
	se := &operations.SAPError{SAPCode: "SAP_ERROR", Message: "Операция SAP завершилась ошибкой."}
	m, ok := val.(map[string]any)
	if !ok || m == nil {
		if s, ok := val.(string); ok && strings.TrimSpace(s) != "" {
			se.Message = redact(strings.TrimSpace(s))
		}
		return se
	}
	errObj, ok := m["error"].(map[string]any)
	if !ok || errObj == nil {
		errObj = m
	}
	if code := strings.TrimSpace(strFromMap(errObj, "code")); code != "" {
		se.SAPCode = code
	}
	if msg := strings.TrimSpace(strFromMap(errObj, "message")); msg != "" {
		se.Message = redact(msg)
	}
	details := map[string]any{}
	copyRedacted := func(src map[string]any, skipTop bool) {
		for k, v := range src {
			if skipTop && (k == "code" || k == "message" || k == "details") {
				continue
			}
			if s, ok := v.(string); ok {
				details[k] = redact(s)
			} else {
				details[k] = v
			}
		}
	}
	if nested, ok := errObj["details"].(map[string]any); ok {
		copyRedacted(nested, false)
	}
	copyRedacted(errObj, true)
	if len(details) > 0 {
		se.Details = details
	}
	if status := intFromAny(details["status"]); status > 0 {
		se.Status = status
	}
	if phase := strings.TrimSpace(strFromMap(details, "phase")); phase != "" {
		se.Phase = phase
	}
	if rawEff := strFromMap(details, "effect"); failure.Effect(rawEff).IsValid() {
		se.Effect = failure.Effect(rawEff)
	}
	if rawRetry := strFromMap(details, "retry"); failure.RetryPolicy(rawRetry).IsValid() {
		se.Retry = failure.RetryPolicy(rawRetry)
	}
	se.ObjectAbsent = boolFromMap(details, "sapObjectAbsent")
	if mut, ok := details["mutationMayHaveOccurred"].(bool); ok {
		se.MutationMayHaveOccur = &mut
	}
	if resp, ok := details["responded"].(bool); ok {
		se.Responded = &resp
	}
	se.Transport = strings.TrimSpace(strFromMap(details, "transport"))
	se.Number = strings.TrimSpace(strFromMap(details, "number"))

	if next := diagnostics.ContextualNextAction(se.SAPCode, se.Details, se.Message); next != "" {
		if se.Details == nil {
			se.Details = map[string]any{}
		}
		if strFromMap(se.Details, "nextAction") == "" {
			se.Details["nextAction"] = next
		}
	}
	if friendly := diagnostics.ErrorMessage(se.SAPCode); friendly != "" && se.Message == "Операция SAP завершилась ошибкой." {
		se.Message = redact(friendly)
	}
	return se
}

func readCredentialFile(path string) (string, error) {
	if strings.TrimSpace(path) == "" {
		return "", errors.New("Укажите абсолютные пути к файлам логина и пароля SAP.")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", errors.New("Не удалось прочитать файл учётных данных SAP.")
	}
	val := strings.TrimSuffix(strings.TrimSuffix(string(data), "\n"), "\r")
	if val == "" || strings.ContainsAny(val, "\r\n\x00") {
		return "", errors.New("Проверьте логин и пароль SAP. Оба значения должны занимать одну строку.")
	}
	return val, nil
}

func clientSpecFromOpProfile(p *operations.ProfileConfig, timeoutMs int) (sap.ClientSpec, diagnostics.Credentials, error) {
	user, pass := p.Credentials.User, p.Credentials.Password
	var err error
	if user == "" && p.UserFile != "" {
		if user, err = readCredentialFile(p.UserFile); err != nil {
			return sap.ClientSpec{}, diagnostics.Credentials{}, err
		}
	}
	if pass == "" && p.PasswordFile != "" {
		if pass, err = readCredentialFile(p.PasswordFile); err != nil {
			return sap.ClientSpec{}, diagnostics.Credentials{}, err
		}
	}
	timeout := defaultSAPHTTPTimeout
	if timeoutMs > 0 {
		timeout = time.Duration(timeoutMs) * time.Millisecond
	}
	return sap.ClientSpec{
		ProfileID: strings.TrimSpace(p.ID), BaseURL: p.BaseURL, System: p.System, Client: p.Client,
		Env: string(policy.ResolveSapEnvironment(opProfileToPolicyInfo(p))), User: user, Password: pass,
		Timeout: timeout, AllowedNamespaces: normalizeNamespaceSet(p.AllowedNamespaces),
	}, diagnostics.Credentials{User: user, Password: pass}, nil
}

func clientSpecFromViewProfile(p views.Profile) (sap.ClientSpec, diagnostics.Credentials, error) {
	timeout := p.Timeout
	if timeout <= 0 {
		timeout = defaultSAPHTTPTimeout
	}
	resolvedEnv := policy.ResolveSapEnvironment(&policy.ProfileInfo{
		ID: p.ID, Env: p.Env, Label: p.Label, Name: p.Name, System: p.System, Client: p.Client, Tier: p.Tier,
	})
	return sap.ClientSpec{
		ProfileID: strings.TrimSpace(p.ID), BaseURL: p.BaseURL, System: p.System, Client: p.Client,
		Env: string(resolvedEnv), User: p.User, Password: p.Password, Timeout: timeout, AllowedNamespaces: p.AllowedNamespaces,
	}, diagnostics.Credentials{User: p.User, Password: p.Password}, nil
}
