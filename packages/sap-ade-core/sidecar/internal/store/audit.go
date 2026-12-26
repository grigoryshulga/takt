package store

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/policy"
)

const (
	AuditEventSchemaVersion = 1
	DefaultAuditStream      = "audit.jsonl"
	kvProposalThreadsKey    = "sap-audit-proposal-threads-v1"
	auditActors             = " agent user human system "
	auditKinds              = " read preflight dry_run propose confirm dismiss publish cts policy execute binding.assignOwner "
	auditOutcomes           = " ok denied error confirmed dismissed pending unknown partial_stopped superseded failed_preflight dry_run "
)

var (
	sensitiveKey = regexp.MustCompile(`(?i)(?:password|passwd|pwd|secret|token|apikey|authorization|authentication|cookie|credential|privatekey|passphrase|sessionid)`)
	redactRes    = []*regexp.Regexp{
		regexp.MustCompile(`(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{6,}`),
		regexp.MustCompile(`(?i)\bBasic\s+[A-Za-z0-9+/=]{6,}`),
		regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}`),
		regexp.MustCompile(`(?i)((?:password|passwd|pwd|secret|token|api[_-]?key|authorization|cookie)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)`),
	}
	ctrlCharRe = regexp.MustCompile(`[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]+`)
)

type AuditTarget struct {
	Type        string `json:"type,omitempty"`
	Name        string `json:"name,omitempty"`
	Method      string `json:"method,omitempty"`
	PackageName string `json:"packageName,omitempty"`
	Transport   string `json:"transport,omitempty"`
}
type AuditCTSReceipt struct {
	Transport   string `json:"transport,omitempty"`
	Task        string `json:"task,omitempty"`
	OperationID string `json:"operationId,omitempty"`
	SourceState string `json:"sourceState,omitempty"`
	Status      string `json:"status,omitempty"`
}
type AuditEvent struct {
	SchemaVersion int              `json:"schemaVersion"`
	ID            string           `json:"id"`
	Timestamp     string           `json:"timestamp"`
	Actor         string           `json:"actor"`
	Kind          string           `json:"kind"`
	ThreadID      *string          `json:"threadId"`
	WorktreeID    *string          `json:"worktreeId"`
	ProfileID     *string          `json:"profileId"`
	System        *string          `json:"system"`
	Client        *string          `json:"client"`
	Env           *string          `json:"env"`
	Tool          *string          `json:"tool"`
	Operation     *string          `json:"operation"`
	Target        *AuditTarget     `json:"target"`
	ProposalID    *string          `json:"proposalId"`
	CTSReceipt    *AuditCTSReceipt `json:"ctsReceipt"`
	Decision      string           `json:"decision"`
	Outcome       string           `json:"outcome"`
	DurationMs    int64            `json:"durationMs"`
	DryRun        bool             `json:"dryRun,omitempty"`
	ErrorCode     string           `json:"errorCode,omitempty"`
	ErrorMessage  string           `json:"errorMessage,omitempty"`
	Metadata      map[string]any   `json:"metadata,omitempty"`
}
type AuditEventDraft struct {
	ID, Timestamp, Actor, Kind, ThreadID, WorktreeID, WorkspaceID, ProfileID, System, Client, Env, Tool, Operation, ProposalID, Decision, Outcome, ErrorCode, ErrorMessage string
	Profile                                                                                                                                                                *policy.ProfileInfo
	Target                                                                                                                                                                 *AuditTarget
	CTSReceipt                                                                                                                                                             *AuditCTSReceipt
	DurationMs                                                                                                                                                             float64
	DryRun                                                                                                                                                                 bool
	Metadata                                                                                                                                                               map[string]any
}
type SanitizeOptions struct {
	Credentials  diagnostics.Credentials
	ExtraSecrets []string
}
type AuditQuery struct {
	WorkspaceID, ThreadID, Env, Kind, Decision, Outcome, Tool, Operation, ProposalID, Search string
	Offset, Limit                                                                            int
}
type AuditFacets struct{ Threads, Tools, Operations []string }
type AuditQueryResult struct {
	SchemaVersion, Total int
	Events               []AuditEvent
	HasMore              bool
	Facets               AuditFacets
}
type AuditSink interface {
	Name() string
	Append(context.Context, AuditEvent) error
}
type AuditLoggerOptions struct {
	Storage KVStore
	Stream  string
	Sinks   []AuditSink
	OnEvent func(AuditEvent)
	Log     func(string)
}
type AuditLogger struct {
	storage       KVStore
	stream, kvKey string
	onEvent       func(AuditEvent)
	log           func(string)
	mu            sync.Mutex
	nextSinkID    uint64
	sinks         map[uint64]AuditSink
}

func RedactAuditText(value string, creds diagnostics.Credentials, extraSecrets []string) string {
	if value == "" {
		return ""
	}
	text := diagnostics.CredentialRedactor(creds)(value)
	for _, s := range extraSecrets {
		if len(s) >= 4 {
			text = strings.ReplaceAll(text, s, "[redacted]")
		}
	}
	for i, re := range redactRes {
		repl := "[redacted]"
		if i == 3 {
			repl = "${1}[redacted]"
		}
		text = re.ReplaceAllString(text, repl)
	}
	return strings.TrimSpace(ctrlCharRe.ReplaceAllString(text, " "))
}
func clampAuditText(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n-1]) + "…"
	}
	return s
}
func ptrVal(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}
func pickAuditToken(v, allowed, fb string) string {
	if v != "" && !strings.Contains(v, " ") && strings.Contains(allowed, " "+v+" ") {
		return v
	}
	return fb
}
func normalizeAuditEnv(raw string) string {
	if e, ok := policy.NormalizeEnvironment(raw); ok {
		return string(e)
	}
	return ""
}
func sanitizeMeta(val any, redact func(string) string, depth int) any {
	if depth > 6 || val == nil {
		return nil
	}
	switch v := val.(type) {
	case string:
		return clampAuditText(redact(v), 500)
	case bool, float64:
		return v
	case []any:
		out := make([]any, min(len(v), 50))
		for i := range out {
			out[i] = sanitizeMeta(v[i], redact, depth+1)
		}
		return out
	case map[string]any:
		keys := slices.Sorted(maps.Keys(v))
		keys = keys[:min(len(keys), 50)]
		out := make(map[string]any, len(keys))
		for _, k := range keys {
			if ck := redact(k); sensitiveKey.MatchString(k) || sensitiveKey.MatchString(ck) {
				out[ck] = "[redacted]"
			} else {
				out[ck] = sanitizeMeta(v[k], redact, depth+1)
			}
		}
		return out
	}
	return nil
}

func SanitizeAuditEvent(d AuditEventDraft, opts SanitizeOptions) AuditEvent {
	redact := func(s string) string { return RedactAuditText(s, opts.Credentials, opts.ExtraSecrets) }
	clean := func(v string, n int) string { return clampAuditText(redact(strings.TrimSpace(v)), n) }
	opt := func(v string, n int) *string {
		if s := clean(v, n); s != "" {
			return &s
		}
		return nil
	}
	envStr := normalizeAuditEnv(d.Env)
	if envStr == "" && d.Profile != nil {
		envStr = string(policy.ResolveSapEnvironment(d.Profile))
	}
	if !policy.IsValidDecision(d.Decision) {
		d.Decision = string(policy.DecisionAllow)
	}
	if _, err := time.Parse(time.RFC3339Nano, d.Timestamp); d.Timestamp == "" || err != nil {
		d.Timestamp = time.Now().UTC().Format(time.RFC3339Nano)
	}
	var dur int64
	if !math.IsNaN(d.DurationMs) && !math.IsInf(d.DurationMs, 0) && d.DurationMs >= 0 {
		dur = int64(math.Round(d.DurationMs))
	}
	if d.Profile != nil {
		d.ProfileID, d.System, d.Client = cmp.Or(d.ProfileID, d.Profile.ID), cmp.Or(d.System, d.Profile.System), cmp.Or(d.Client, d.Profile.Client)
	}
	ev := AuditEvent{
		AuditEventSchemaVersion, cmp.Or(clean(d.ID, 128), uuid.NewString()), d.Timestamp,
		pickAuditToken(d.Actor, auditActors, "agent"), pickAuditToken(d.Kind, auditKinds, "read"),
		opt(d.ThreadID, 160), opt(cmp.Or(d.WorktreeID, d.WorkspaceID), 200), opt(d.ProfileID, 128),
		opt(d.System, 80), opt(d.Client, 16), opt(envStr, 32), opt(d.Tool, 120), opt(d.Operation, 120),
		nil, opt(d.ProposalID, 128), nil, d.Decision, pickAuditToken(d.Outcome, auditOutcomes, "ok"),
		dur, d.DryRun, clean(d.ErrorCode, 80), clean(d.ErrorMessage, 500), nil,
	}
	if d.Target != nil {
		if t := (AuditTarget{clean(d.Target.Type, 120), clean(d.Target.Name, 120), clean(d.Target.Method, 120), clean(d.Target.PackageName, 120), clean(d.Target.Transport, 120)}); t != (AuditTarget{}) {
			ev.Target = &t
		}
	}
	if d.CTSReceipt != nil {
		if r := (AuditCTSReceipt{clean(d.CTSReceipt.Transport, 120), clean(d.CTSReceipt.Task, 120), clean(d.CTSReceipt.OperationID, 120), clean(d.CTSReceipt.SourceState, 120), clean(d.CTSReceipt.Status, 120)}); r != (AuditCTSReceipt{}) {
			ev.CTSReceipt = &r
		}
	}
	var g any
	if len(d.Metadata) > 0 {
		if b, err := json.Marshal(d.Metadata); err == nil && json.Unmarshal(b, &g) == nil {
			if m, ok := sanitizeMeta(g, redact, 0).(map[string]any); ok && len(m) > 0 {
				ev.Metadata = m
			}
		}
	}
	return ev
}

func NewAuditLogger(opts AuditLoggerOptions) *AuditLogger {
	if opts.Log == nil {
		opts.Log = func(string) {}
	}
	stream := cmp.Or(strings.TrimSpace(opts.Stream), DefaultAuditStream)
	a := &AuditLogger{storage: opts.Storage, stream: stream, kvKey: "sap-audit-log-v1-" + stream, onEvent: opts.OnEvent, log: opts.Log, sinks: map[uint64]AuditSink{}}
	for _, s := range opts.Sinks {
		a.RegisterSink(s)
	}
	return a
}
func (a *AuditLogger) readKVLocked(ctx context.Context, key string, dst any) error {
	raw, ok, err := a.storage.Get(ctx, key)
	if err == nil && ok {
		_ = json.Unmarshal(raw, dst)
	}
	return err
}
func (a *AuditLogger) Record(ctx context.Context, draft AuditEventDraft, opts SanitizeOptions) AuditEvent {
	ev := SanitizeAuditEvent(draft, opts)
	_ = a.RecordSanitized(ctx, ev)
	return ev
}
func (a *AuditLogger) RecordSanitized(ctx context.Context, ev AuditEvent) error {
	if a.storage == nil {
		return errors.New("audit storage is nil")
	}
	raw, err := json.Marshal(ev)
	if err != nil {
		return err
	}
	a.mu.Lock()
	if err = a.storage.AppendLine(ctx, a.stream, string(raw)); errors.Is(err, ErrAppendLineUnsupported) {
		var lines []string
		if err = a.readKVLocked(ctx, a.kvKey, &lines); err == nil {
			var enc []byte
			if enc, err = json.Marshal(append(lines[max(0, len(lines)-2499):], string(raw))); err == nil {
				err = a.storage.Set(ctx, a.kvKey, enc)
			}
		}
	}
	sinks := slices.Collect(maps.Values(a.sinks))
	a.mu.Unlock()
	if err != nil {
		a.log(fmt.Sprintf("SAP ADE primary audit log failed: %v", err))
		return err
	}
	for _, s := range sinks {
		if sErr := SafeInvoke("sink", func() error { return s.Append(ctx, ev) }); sErr != nil {
			a.log(fmt.Sprintf("SAP ADE audit sink (%s) failed: %v", s.Name(), sErr))
		}
	}
	if a.onEvent != nil {
		_ = SafeInvoke("onEvent", func() error { a.onEvent(ev); return nil })
	}
	return nil
}
func (a *AuditLogger) proposalThreads(ctx context.Context, proposalID, threadID string) string {
	p := strings.TrimSpace(proposalID)
	if p == "" || a.storage == nil {
		return ""
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	pt := map[string]string{}
	_ = a.readKVLocked(ctx, kvProposalThreadsKey, &pt)
	if t := strings.TrimSpace(threadID); t != "" {
		if len(pt) >= 500 {
			for k := range pt {
				delete(pt, k)
				break
			}
		}
		pt[p] = t
		if enc, err := json.Marshal(pt); err == nil {
			_ = a.storage.Set(ctx, kvProposalThreadsKey, enc)
		}
	}
	return strings.TrimSpace(pt[p])
}
func (a *AuditLogger) LinkProposalThread(ctx context.Context, proposalID, threadID string) {
	a.proposalThreads(ctx, proposalID, threadID)
}
func (a *AuditLogger) ResolveProposalThread(ctx context.Context, proposalID string) string {
	return a.proposalThreads(ctx, proposalID, "")
}
func (a *AuditLogger) RegisterSink(sink AuditSink) func() {
	if sink == nil {
		return func() {}
	}
	a.mu.Lock()
	a.nextSinkID++
	id := a.nextSinkID
	a.sinks[id] = sink
	a.mu.Unlock()
	return func() { a.mu.Lock(); delete(a.sinks, id); a.mu.Unlock() }
}
func (a *AuditLogger) eachSink(clearAll bool, fn func(AuditSink)) error {
	a.mu.Lock()
	sinks := slices.Collect(maps.Values(a.sinks))
	if clearAll {
		clear(a.sinks)
	}
	a.mu.Unlock()
	for _, s := range sinks {
		fn(s)
	}
	return nil
}
func (a *AuditLogger) Flush(ctx context.Context) error {
	return a.eachSink(false, func(s AuditSink) {
		if f, ok := s.(interface{ Flush(context.Context) error }); ok {
			_ = f.Flush(ctx)
		}
	})
}
func (a *AuditLogger) Dispose(ctx context.Context) error {
	return a.eachSink(true, func(s AuditSink) {
		if d, ok := s.(interface{ Dispose(context.Context) error }); ok {
			_ = d.Dispose(ctx)
		}
	})
}
func (a *AuditLogger) Query(ctx context.Context, f AuditQuery) (AuditQueryResult, error) {
	var rawLines []string
	if a.storage != nil {
		a.mu.Lock()
		err := error(nil)
		if rawLines, err = a.storage.ReadLines(ctx, a.stream, 0); errors.Is(err, ErrAppendLineUnsupported) {
			err = a.readKVLocked(ctx, a.kvKey, &rawLines)
		}
		a.mu.Unlock()
		if err != nil {
			return AuditQueryResult{}, err
		}
	}
	env, dec := normalizeAuditEnv(f.Env), ""
	if policy.IsValidDecision(f.Decision) {
		dec = f.Decision
	}
	wsID, thID, tool, op, propID := strings.TrimSpace(f.WorkspaceID), strings.TrimSpace(f.ThreadID), strings.TrimSpace(f.Tool), strings.TrimSpace(f.Operation), strings.TrimSpace(f.ProposalID)
	kind, outcome, search := pickAuditToken(f.Kind, auditKinds, ""), pickAuditToken(f.Outcome, auditOutcomes, ""), strings.ToLower(strings.TrimSpace(f.Search))
	threads, tools, ops, seen, filtered := []string{}, []string{}, []string{}, map[string]bool{}, []AuditEvent{}
	add := func(dst *[]string, tag, v string) {
		if v != "" && !seen[tag+v] {
			seen[tag+v], *dst = true, append(*dst, v)
		}
	}
	for i := len(rawLines) - 1; i >= 0; i-- {
		var ev AuditEvent
		if strings.TrimSpace(rawLines[i]) == "" || json.Unmarshal([]byte(rawLines[i]), &ev) != nil || ev.SchemaVersion != AuditEventSchemaVersion || ev.Timestamp == "" {
			continue
		}
		if s := normalizeAuditEnv(ptrVal(ev.Env)); s != "" {
			ev.Env = &s
		}
		if wsID != "" && ptrVal(ev.WorktreeID) != wsID {
			continue
		}
		add(&threads, "t:", ptrVal(ev.ThreadID))
		add(&tools, "l:", ptrVal(ev.Tool))
		add(&ops, "o:", ptrVal(ev.Operation))
		if (thID != "" && ptrVal(ev.ThreadID) != thID) || (env != "" && ptrVal(ev.Env) != env) || (kind != "" && ev.Kind != kind) ||
			(dec != "" && ev.Decision != dec) || (outcome != "" && ev.Outcome != outcome) || (tool != "" && ptrVal(ev.Tool) != tool) ||
			(op != "" && ptrVal(ev.Operation) != op) || (propID != "" && ptrVal(ev.ProposalID) != propID) ||
			(search != "" && !strings.Contains(strings.ToLower(rawLines[i]), search)) {
			continue
		}
		filtered = append(filtered, ev)
	}
	slices.Sort(tools)
	slices.Sort(ops)
	off, lim, page := max(f.Offset, 0), clampPositive(f.Limit, 100, 500), []AuditEvent{}
	if off < len(filtered) {
		page = filtered[off:min(off+lim, len(filtered))]
	}
	return AuditQueryResult{AuditEventSchemaVersion, len(filtered), page, off+len(page) < len(filtered), AuditFacets{threads, tools, ops}}, nil
}
