package sap

import (
	"bytes"
	"cmp"
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"log/slog"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

const (
	LevelTrace  = slog.LevelDebug - 4
	LevelDebug  = slog.LevelDebug
	LevelInfo   = slog.LevelInfo
	LevelWarn   = slog.LevelWarn
	LevelError  = slog.LevelError
	LevelSilent = slog.LevelError + 8
)

var (
	logLevelNames          = map[string]slog.Level{"silent": LevelSilent, "off": LevelSilent, "none": LevelSilent, "error": LevelError, "warn": LevelWarn, "warning": LevelWarn, "info": LevelInfo, "debug": LevelDebug, "trace": LevelTrace}
	authBasicPattern       = regexp.MustCompile(`(?i)\bBasic\s+([A-Za-z0-9+/=_-]+)`)
	authHeaderBasic        = regexp.MustCompile(`(?i)\bAuthorization\s*[:=]\s*Basic\s+\S+`)
	authBearerPattern      = regexp.MustCompile(`(?i)\bBearer\s+[A-Za-z0-9._~+/=-]+`)
	jwtPattern             = regexp.MustCompile(`eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*`)
	sapEnvCredPattern      = regexp.MustCompile(`(?i)\bSAP_(?:USER|PASSWORD)(?:_FILE)?\s*=\s*[^\s,;'"&)}\]]+`)
	credMarkerPattern      = regexp.MustCompile(`[^\s,;'"` + "`" + `=(){}\[\]]*\.(?:sap-ade-credentials|orca-sap-worktrees-credentials)[^\s,;'"` + "`" + `(){}\[\]]*`)
	sensitiveKeySubstrings = []string{"authorization", "password", "passwd", "secret", "token", "cookie", "credential", "user_file", "password_file"}
	sensitiveExactKeys     = []string{"source", "lines", "where", "patch", "diff"}
)

type (
	LogConfig struct {
		Level         slog.Level
		Format, Debug string
		filter        nsFilter
	}
	nsFilter struct {
		hasPatterns        bool
		includes, excludes []string
	}
	redactor struct {
		secrets                   []string
		minSecretLen, minCheckLen int
		replacer                  *strings.Replacer
	}
	callCtxKey  struct{}
	callContext struct {
		id, tool string
		seq      uint64
	}
	redactingHandler struct {
		cfg              LogConfig
		redactor         *redactor
		baseInner, inner slog.Handler
		ns               string
		nsEnabled        bool
	}
	Logger struct {
		handler  *redactingHandler
		slogger  *slog.Logger
		redactor *redactor
	}
)

func buildAuthSecrets(user, pass, bearer string, extra ...string) (secrets []string) {
	if bearer != "" {
		secrets = append(secrets, "Bearer "+bearer, bearer)
	}
	if user != "" || pass != "" {
		raw := base64.StdEncoding.EncodeToString([]byte(user + ":" + pass))
		secrets = append(secrets, "Basic "+raw, raw)
	}
	for _, s := range append([]string{pass}, extra...) {
		if s != "" {
			secrets = append(secrets, s)
		}
	}
	return
}
func LoadLogConfig(lookup func(string) (string, bool)) LogConfig {
	cfg := LogConfig{Level: LevelError, Format: "json"}
	if lookup == nil {
		return cfg
	}
	if debugRaw, _ := lookup("SAP_ADE_DEBUG"); strings.TrimSpace(debugRaw) != "" {
		cfg.Debug = strings.TrimSpace(debugRaw)
		for part := range strings.SplitSeq(cfg.Debug, ",") {
			if pat := strings.TrimSpace(part); pat != "" {
				cfg.filter.hasPatterns = true
				if excl, neg := strings.CutPrefix(pat, "-"); neg {
					if excl = strings.TrimSpace(excl); excl != "" {
						cfg.filter.excludes = append(cfg.filter.excludes, excl)
					}
				} else {
					cfg.filter.includes = append(cfg.filter.includes, pat)
				}
			}
		}
	}
	if levelRaw, ok := lookup("SAP_ADE_LOG_LEVEL"); ok && strings.TrimSpace(levelRaw) != "" {
		if lvl, valid := logLevelNames[lowerTrim(levelRaw)]; valid {
			cfg.Level = lvl
		}
	} else if cfg.Debug != "" {
		cfg.Level = LevelDebug
	}
	if formatRaw, ok := lookup("SAP_ADE_LOG_FORMAT"); ok && (lowerTrim(formatRaw) == "pretty" || lowerTrim(formatRaw) == "text") {
		cfg.Format = "text"
	}
	return cfg
}
func (f nsFilter) matches(ns string) bool {
	return !f.hasPatterns || (!slices.ContainsFunc(f.excludes, func(p string) bool { return matchGlob(p, ns) }) && (len(f.includes) == 0 || slices.ContainsFunc(f.includes, func(p string) bool { return matchGlob(p, ns) })))
}
func matchGlob(pattern, s string) bool {
	px, sx, starIdx, matchIdx := 0, 0, -1, 0
	for sx < len(s) {
		switch {
		case px < len(pattern) && (pattern[px] == '?' || pattern[px] == s[sx]):
			px, sx = px+1, sx+1
		case px < len(pattern) && pattern[px] == '*':
			starIdx, matchIdx, px = px, sx, px+1
		case starIdx != -1:
			px, matchIdx, sx = starIdx+1, matchIdx+1, matchIdx+1
		default:
			return false
		}
	}
	for ; px < len(pattern) && pattern[px] == '*'; px++ {
	}
	return px == len(pattern)
}
func newRedactor(secrets []string) *redactor {
	var dedup []string
	for _, s := range secrets {
		if s != "" && !slices.Contains(dedup, s) {
			dedup = append(dedup, s)
		}
	}
	slices.SortFunc(dedup, func(a, b string) int { return cmp.Or(len(b)-len(a), strings.Compare(a, b)) })
	r := &redactor{secrets: dedup, minCheckLen: 7}
	if len(dedup) > 0 {
		r.minSecretLen, r.minCheckLen = len(dedup[len(dedup)-1]), min(7, len(dedup[len(dedup)-1]))
		pairs := make([]string, 0, len(dedup)*2)
		for _, s := range dedup {
			pairs = append(pairs, s, "[REDACTED]")
		}
		r.replacer = strings.NewReplacer(pairs...)
	}
	return r
}
func (r *redactor) redact(text string) string {
	if r == nil || len(text) < r.minCheckLen {
		return text
	}
	if r.replacer != nil && len(text) >= r.minSecretLen && slices.ContainsFunc(r.secrets, func(s string) bool { return len(text) >= len(s) && strings.Contains(text, s) }) {
		text = r.replacer.Replace(text)
	}
	if len(text) < 7 {
		return text
	}
	for _, rule := range []struct {
		needle string
		re     *regexp.Regexp
	}{{"eyJ", jwtPattern}, {"-credentials", credMarkerPattern}} {
		if strings.Contains(text, rule.needle) {
			text = rule.re.ReplaceAllString(text, "[REDACTED]")
		}
	}
	if strings.Contains(text, "SAP_") || strings.Contains(text, "sap_") {
		text = sapEnvCredPattern.ReplaceAllString(text, "[REDACTED]")
	}
	if low := strings.ToLower(text); strings.Contains(low, "basic ") || strings.Contains(low, "basic\t") || strings.Contains(low, "bearer ") || strings.Contains(low, "bearer\t") {
		if strings.Contains(low, "authorization") {
			text = authHeaderBasic.ReplaceAllString(text, "[REDACTED]")
		}
		text = authBearerPattern.ReplaceAllString(text, "[REDACTED]")
		if authBasicPattern.MatchString(text) {
			text = authBasicPattern.ReplaceAllStringFunc(text, func(match string) string {
				if p := authBasicPattern.FindStringSubmatch(match); len(p) >= 2 && looksLikeBasicCredential(p[1]) {
					return "[REDACTED]"
				}
				return match
			})
		}
	}
	return text
}
func looksLikeBasicCredential(token string) bool {
	if len(token) < 4 {
		return false
	}
	if strings.HasSuffix(token, "=") {
		return true
	}
	for _, enc := range []*base64.Encoding{base64.StdEncoding, base64.RawStdEncoding} {
		if decoded, err := enc.DecodeString(token); err == nil && bytes.IndexByte(decoded, ':') >= 0 {
			return true
		}
	}
	return false
}
func isSensitiveKey(key string) bool {
	low := strings.ToLower(key)
	return low != "" && (slices.Contains(sensitiveExactKeys, low) || slices.ContainsFunc(sensitiveKeySubstrings, func(sub string) bool { return strings.Contains(low, sub) }))
}
func WithCallContext(ctx context.Context, callID, tool string) context.Context {
	return context.WithValue(ctx, callCtxKey{}, callContext{id: callID, tool: tool})
}
func withCallSeq(ctx context.Context, seq uint64, tool string) context.Context {
	return context.WithValue(ctx, callCtxKey{}, callContext{seq: seq, tool: tool})
}
func newRedactingHandler(cfg LogConfig, r *redactor, w io.Writer) *redactingHandler {
	w = cmp.Or(w, io.Writer(os.Stderr))
	opts := &slog.HandlerOptions{
		Level: LevelTrace,
		ReplaceAttr: func(_ []string, a slog.Attr) slog.Attr {
			if a.Key == slog.LevelKey {
				if lvl, ok := a.Value.Any().(slog.Level); ok {
					a.Value = slog.StringValue(condStr(lvl <= LevelTrace, "TRACE", condStr(lvl < LevelInfo, "DEBUG", condStr(lvl < LevelWarn, "INFO", condStr(lvl < LevelError, "WARN", "ERROR")))))
				}
			}
			return a
		},
	}
	inner := slog.Handler(slog.NewJSONHandler(w, opts))
	if cfg.Format == "text" {
		inner = slog.NewTextHandler(w, opts)
	}
	return &redactingHandler{cfg, r, inner, inner, "", cfg.filter.matches("")}
}
func (h *redactingHandler) Enabled(_ context.Context, level slog.Level) bool {
	return h.cfg.Level < LevelSilent && level >= h.cfg.Level && (level >= LevelWarn || h.nsEnabled)
}
func (h *redactingHandler) Handle(ctx context.Context, record slog.Record) error {
	if !h.Enabled(ctx, record.Level) {
		return nil
	}
	clean := slog.NewRecord(record.Time, record.Level, h.redactor.redact(record.Message), record.PC)
	if ctx != nil {
		if cc, ok := ctx.Value(callCtxKey{}).(callContext); ok {
			if id := cmp.Or(cc.id, condStr(cc.seq != 0, "c"+strconv.FormatUint(cc.seq, 10), "")); id != "" {
				clean.AddAttrs(slog.String("callId", h.redactor.redact(id)))
			}
			if cc.tool != "" {
				clean.AddAttrs(slog.String("tool", h.redactor.redact(cc.tool)))
			}
		}
	}
	record.Attrs(func(a slog.Attr) bool { clean.AddAttrs(h.scrubAttr(a)); return true })
	return h.inner.Handle(ctx, clean)
}
func (h *redactingHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	if len(attrs) == 0 {
		return h
	}
	scrubbed := make([]slog.Attr, len(attrs))
	for i, a := range attrs {
		scrubbed[i] = h.scrubAttr(a)
	}
	cp := *h
	cp.baseInner, cp.inner = h.baseInner.WithAttrs(scrubbed), h.inner.WithAttrs(scrubbed)
	return &cp
}
func (h *redactingHandler) WithGroup(name string) slog.Handler {
	if name == "" {
		return h
	}
	cp := *h
	cp.baseInner, cp.inner = h.baseInner.WithGroup(name), h.inner.WithGroup(name)
	return &cp
}
func (h *redactingHandler) withNS(ns string) *redactingHandler {
	inner := h.baseInner
	if ns != "" {
		inner = h.baseInner.WithAttrs([]slog.Attr{slog.String("ns", ns)})
	}
	return &redactingHandler{h.cfg, h.redactor, h.baseInner, inner, ns, h.cfg.filter.matches(ns)}
}
func (h *redactingHandler) scrubAttr(a slog.Attr) slog.Attr {
	a.Value = a.Value.Resolve()
	if isSensitiveKey(a.Key) {
		return slog.String(a.Key, "[REDACTED]")
	}
	switch a.Value.Kind() {
	case slog.KindString:
		return slog.String(a.Key, h.redactor.redact(a.Value.String()))
	case slog.KindGroup:
		group := a.Value.Group()
		scrubbed := make([]slog.Attr, len(group))
		for i, item := range group {
			scrubbed[i] = h.scrubAttr(item)
		}
		return slog.Attr{Key: a.Key, Value: slog.GroupValue(scrubbed...)}
	case slog.KindAny:
		switch v := a.Value.Any().(type) {
		case nil:
			return a
		case error:
			return slog.String(a.Key, h.redactor.redact(v.Error()))
		case fmt.Stringer:
			return slog.String(a.Key, h.redactor.redact(v.String()))
		case []string:
			out := make([]string, len(v))
			for i, item := range v {
				out[i] = h.redactor.redact(item)
			}
			return slog.Any(a.Key, out)
		default:
			return slog.String(a.Key, h.redactor.redact(fmt.Sprint(v)))
		}
	}
	return a
}
func NewLogger(cfg LogConfig, secrets []string) *Logger {
	return NewLoggerWithWriter(cfg, secrets, os.Stderr)
}
func NewLoggerWithWriter(cfg LogConfig, secrets []string, w io.Writer) *Logger {
	return newLoggerWithRedactor(cfg, newRedactor(secrets), w)
}
func newLoggerWithRedactor(cfg LogConfig, r *redactor, w io.Writer) *Logger {
	h := newRedactingHandler(cfg, r, w)
	return &Logger{h, slog.New(h), r}
}
func (l *Logger) WithNS(ns string) *Logger {
	if l == nil {
		return nil
	}
	h := l.handler.withNS(ns)
	return &Logger{h, slog.New(h), l.redactor}
}
func (l *Logger) Level() slog.Level {
	if l == nil {
		return LevelSilent
	}
	return l.handler.cfg.Level
}
func (l *Logger) Enabled(ctx context.Context, level slog.Level) bool {
	return l != nil && l.handler.Enabled(ctx, level)
}
func (l *Logger) Redact(text string) string {
	if l == nil || l.redactor == nil {
		return text
	}
	return l.redactor.redact(text)
}
func (l *Logger) emit(ctx context.Context, level slog.Level, msg string, args ...any) {
	if l != nil && l.handler.Enabled(ctx, level) {
		l.slogger.Log(ctx, level, msg, args...)
	}
}
func (l *Logger) Trace(ctx context.Context, msg string, args ...any) {
	l.emit(ctx, LevelTrace, msg, args...)
}
func (l *Logger) Debug(ctx context.Context, msg string, args ...any) {
	l.emit(ctx, LevelDebug, msg, args...)
}
func (l *Logger) Info(ctx context.Context, msg string, args ...any) {
	l.emit(ctx, LevelInfo, msg, args...)
}
func (l *Logger) Warn(ctx context.Context, msg string, args ...any) {
	l.emit(ctx, LevelWarn, msg, args...)
}
func (l *Logger) Error(ctx context.Context, msg string, args ...any) {
	l.emit(ctx, LevelError, msg, args...)
}
