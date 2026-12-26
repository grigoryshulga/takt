package codeexec

import (
	"cmp"
	"encoding/base64"
	"regexp"
	"slices"
	"strings"

	"sap-ade-sidecar/internal/domain/diagnostics"
)

type (
	PIIRedactionMode string
	SanitizeOptions  struct {
		Credentials  diagnostics.Credentials
		ExtraSecrets []string
		PIIRedaction PIIRedactionMode
	}
	RedactionStats struct {
		SecretsRedacted      int `json:"secretsRedacted"`
		HostsRedacted        int `json:"hostsRedacted"`
		PIIRedacted          int `json:"piiRedacted"`
		TotalRedacted        int `json:"totalRedacted"`
		ControlCharsStripped int `json:"controlCharsStripped,omitempty"`
	}
	reRule struct {
		re   *regexp.Regexp
		repl string
	}
)

const (
	PIIRedactionContextual PIIRedactionMode = "contextual"
	PIIRedactionStrict     PIIRedactionMode = "strict"
	PIIRedactionOff        PIIRedactionMode = "off"
	redactedSecret                          = "[REDACTED]"
	redactedHost                            = "<REDACTED_HOST>"
	redactedPII                             = "[REDACTED_PII]"
	maxSanitizeDepth                        = 16
)

func rr(pat, repl string) reRule { return reRule{regexp.MustCompile(pat), repl} }

var (
	secretRules     = []reRule{rr(`(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?-----END [A-Z0-9 ]*PRIVATE KEY-----`, redactedSecret), rr(`(?i)\bBasic\s+[A-Za-z0-9+/=]{6,}`, "Basic "+redactedSecret), rr(`(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{6,}`, "Bearer "+redactedSecret), rr(`\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}`, redactedSecret), rr(`(?i)\b(MYSAPSSO2|SAP-PASSPORT|SAP_SESSIONID_[A-Z0-9_]+)\s*=\s*[^\s;,]+`, "$1="+redactedSecret), rr(`(?i)(\b(?:password|passwd|pwd|secret|token|api[_-]?key|authorization|cookie|passphrase|client_secret|access_token|refresh_token)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&]+)`, "${1}"+redactedSecret), rr(`(?i)\b(https?|rfc|sap)://([^/\s:@]+):([^/\s@]+)@`, "${1}://"+redactedSecret+":"+redactedSecret+"@")}
	hostRules       = []reRule{rr(`(?i)(\b(?:ashost|mshost|gwhost|snc_partnername|router|saprouter)\s*[:=]\s*)([^\s,;&"']+)`, "${1}"+redactedHost), rr(`/H/[A-Za-z0-9._-]+(?:/S/[A-Za-z0-9._-]+)?(?:/H/[A-Za-z0-9._-]+(?:/S/[A-Za-z0-9._-]+)?)*`, redactedHost), rr(`(?i)\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:corp|local|internal|lan|intranet|home\.arpa|sap\.local)\b(?::\d{1,5})?`, redactedHost), rr(`\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b(?::\d{1,5})?`, redactedHost)}
	piiRules        = []reRule{rr(`(?i)\b[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,}\b`, redactedPII), rr(`(?i)((?:^|[\s,;(|])(?:email|e-mail|phone|mobile|tel|телефон|паспорт|passport|snils|снилс|inn|инн|fio|фио|iban|card)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\n,;|]+)`, "${1}"+redactedPII)}
	strictPIIRules  = []reRule{rr(`\b\d{3}-\d{3}-\d{3}[\s-]\d{2}\b`, redactedPII), rr(`\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b`, redactedPII), rr(`(?:\+?\d[\d\s\-().]{8,16}\d)`, redactedPII), rr(`\b\d{2}\s?\d{2}\s?\d{6}\b`, redactedPII)}
	cardCandidateRe = regexp.MustCompile(`\b(?:\d[ -]?){13,19}\b`)
	secretKeyHints  = strings.Fields("password passwd pwd secret token apikey api_key authorization cookie credential privatekey private_key passphrase mysapsso2 sessionid session_id")
	hostKeyHints    = strings.Fields("ashost mshost gwhost saprouter hostname host_name server_host ip_addr ipaddr")
	piiKeyHints     = strings.Fields("email e_mail smtp_addr mail phone mobile tel_number telf1 telf2 tel_extens telephone fio fullname full_name name_first name_last first_name last_name vorna nachn name1 name2 mc_name1 mc_name2 person_name passport snils inn stcd1 stcd2 taxnum idnumber doc_num iban bankn card_number cardnum pan birth gbdat birthdate date_of_birth address stras street house_num home_addr")
)

func NormalizePIIRedactionMode(mode PIIRedactionMode) PIIRedactionMode {
	if m := PIIRedactionMode(low(string(mode))); m == PIIRedactionStrict || m == PIIRedactionOff {
		return m
	}
	return PIIRedactionContextual
}
func SanitizeOutput(value any, opts SanitizeOptions) (any, RedactionStats) {
	return runSanitize("", value, opts)
}
func SanitizeText(fieldKey, text string, opts SanitizeOptions) (string, RedactionStats) {
	out, st := runSanitize(fieldKey, text, opts)
	return out.(string), st
}
func runSanitize(fieldKey string, value any, opts SanitizeOptions) (any, RedactionStats) {
	opts.PIIRedaction = NormalizePIIRedactionMode(opts.PIIRedaction)
	var stats RedactionStats
	raw := append(slices.Clone(opts.ExtraSecrets), opts.Credentials.Password)
	if opts.Credentials.User != "" && opts.Credentials.Password != "" {
		b64 := base64.StdEncoding.EncodeToString([]byte(opts.Credentials.User + ":" + opts.Credentials.Password))
		raw = append(raw, b64, "Basic "+b64)
	}
	for i, s := range raw {
		raw[i] = trim(s)
	}
	slices.SortFunc(raw, func(a, b string) int { return cmp.Or(cmp.Compare(len(b), len(a)), cmp.Compare(a, b)) })
	var dyn []reRule
	for _, s := range slices.Compact(raw) {
		if len(s) >= 3 {
			dyn = append(dyn, rr("(?i)"+regexp.QuoteMeta(s), redactedSecret))
		}
	}
	out := sanitizeNode(fieldKey, value, dyn, opts, &stats, 0)
	stats.TotalRedacted = stats.SecretsRedacted + stats.HostsRedacted + stats.PIIRedacted
	return out, stats
}
func mapSlice[T any](in []T, fn func(T) T) []T {
	out := make([]T, len(in))
	for i, x := range in {
		out[i] = fn(x)
	}
	return out
}
func mapMap[V any](in map[string]V, fn func(string, V) V) map[string]V {
	out := make(map[string]V, len(in))
	for k, v := range in {
		out[k] = fn(k, v)
	}
	return out
}
func sanitizeNode(key string, node any, dyn []reRule, opts SanitizeOptions, stats *RedactionStats, depth int) any {
	if node == nil {
		return nil
	}
	if depth > maxSanitizeDepth {
		stats.SecretsRedacted++
		return redactedSecret
	}
	switch v := node.(type) {
	case string:
		return sanitizeString(key, v, dyn, opts, stats)
	case []string:
		return mapSlice(v, func(x string) string { return sanitizeString(key, x, dyn, opts, stats) })
	case []any:
		return mapSlice(v, func(x any) any { return sanitizeNode(key, x, dyn, opts, stats, depth+1) })
	case map[string]string:
		return mapMap(v, func(k, x string) string { return sanitizeString(k, x, dyn, opts, stats) })
	case map[string]any:
		return mapMap(v, func(k string, x any) any {
			if hasKeyHint(k, secretKeyHints) {
				if x != nil && x != "" {
					stats.SecretsRedacted++
				}
				return redactedSecret
			}
			return sanitizeNode(k, x, dyn, opts, stats, depth+1)
		})
	case map[string][]any:
		return mapMap(v, func(k string, rows []any) []any { return sanitizeNode(k, rows, dyn, opts, stats, depth+1).([]any) })
	default:
		return node
	}
}
func sanitizeString(key, input string, dyn []reRule, opts SanitizeOptions, stats *RedactionStats) string {
	if input == "" {
		return ""
	}
	s := strings.Map(func(r rune) rune {
		if (r >= 0xE0000 && r <= 0xE007F) || (r >= 0x202A && r <= 0x202E) || (r >= 0x2066 && r <= 0x2069) || r == 0x200E || r == 0x200F || r == 0x200B || r == 0x200C || r == 0x200D || r == 0xFEFF || (r < 0x20 && r != '\n' && r != '\r' && r != '\t') || r == 0x7F {
			stats.ControlCharsStripped++
			return -1
		}
		return r
	}, input)
	if isSec, isHost := hasKeyHint(key, secretKeyHints), hasKeyHint(key, hostKeyHints); isSec || isHost {
		if trim(s) == "" {
			return s
		}
		if isSec {
			stats.SecretsRedacted++
			return redactedSecret
		}
		stats.HostsRedacted++
		return redactedHost
	}
	s = applyRules(s, dyn, &stats.SecretsRedacted)
	if opts.Credentials.User != "" || opts.Credentials.Password != "" {
		if r := diagnostics.CredentialRedactor(opts.Credentials)(s); r != s {
			stats.SecretsRedacted, s = stats.SecretsRedacted+1, r
		}
	}
	s = applyRules(applyRules(s, secretRules, &stats.SecretsRedacted), hostRules, &stats.HostsRedacted)
	if opts.PIIRedaction == PIIRedactionOff {
		return s
	}
	if hasKeyHint(key, piiKeyHints) {
		if t := trim(s); t != "" && t != redactedSecret && t != redactedHost && t != redactedPII {
			stats.PIIRedacted++
			return redactedPII
		}
		return s
	}
	s = cardCandidateRe.ReplaceAllStringFunc(applyRules(s, piiRules, &stats.PIIRedacted), func(m string) string {
		if !validLuhnMatch(m) {
			return m
		}
		stats.PIIRedacted++
		return redactedPII
	})
	if opts.PIIRedaction == PIIRedactionStrict {
		s = applyRules(s, strictPIIRules, &stats.PIIRedacted)
	}
	return s
}
func hasKeyHint(key string, hints []string) bool {
	l := low(key)
	return l != "" && slices.ContainsFunc(hints, func(h string) bool { return strings.Contains(l, h) })
}
func applyRules(s string, rules []reRule, counter *int) string {
	for _, r := range rules {
		if n := len(r.re.FindAllStringIndex(s, -1)); n > 0 {
			*counter, s = *counter+n, r.re.ReplaceAllString(s, r.repl)
		}
	}
	return s
}
func validLuhnMatch(s string) bool {
	sum, n := 0, 0
	for i := len(s) - 1; i >= 0; i-- {
		if d := int(s[i] - '0'); d >= 0 && d <= 9 {
			if n%2 == 1 {
				d = d*2 - d/5*9
			}
			sum, n = sum+d, n+1
		}
	}
	return n >= 13 && n <= 19 && sum%10 == 0
}
