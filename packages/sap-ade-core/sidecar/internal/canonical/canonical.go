package canonical

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"
)

const ThreadBindingKeyPrefix = "thread-binding-v1-"

var (
	etagPattern      = regexp.MustCompile(`^"[a-fA-F0-9]{64}"$`)
	transportPattern = regexp.MustCompile(`^[A-Z0-9]{1,20}$`)
	hex64Pattern     = regexp.MustCompile(`^[a-f0-9]{64}$`)
	identPattern     = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	clientPattern    = regexp.MustCompile(`^\d{3}$`)
	wslPathPattern   = regexp.MustCompile(`(?i)^[\\/]{2}wsl(?:\$|\.localhost)[\\/]`)
)

type Route struct {
	ID      string `json:"id,omitempty"`
	System  string `json:"system"`
	Client  string `json:"client"`
	BaseURL string `json:"baseUrl"`
}

type Destination struct {
	System  string `json:"system"`
	Client  string `json:"client"`
	BaseURL string `json:"baseUrl"`
}

func IsValidEtag(value string) bool      { return etagPattern.MatchString(value) }
func IsValidTransport(value string) bool { return transportPattern.MatchString(value) }
func IsValidHex64(value string) bool     { return hex64Pattern.MatchString(value) }
func IsLocal(hostID, path string) bool {
	return (hostID == "" || hostID == "local") && !wslPathPattern.MatchString(path)
}

func NormalizeLines(text string) []string {
	if text == "" {
		return []string{}
	}
	norm := strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n")
	return strings.Split(strings.TrimSuffix(norm, "\n"), "\n")
}

// CanonicalJSON serializes v into deterministic compact JSON matching JS canonical():
// UTF-16 code-unit sorted keys, no whitespace, no HTML escaping.
func CanonicalJSON(v any) (string, error) {
	var raw, out bytes.Buffer
	enc := json.NewEncoder(&raw)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return "", err
	}
	dec := json.NewDecoder(&raw)
	dec.UseNumber()
	var parsed, extra any
	if err := dec.Decode(&parsed); err != nil {
		return "", err
	}
	if err := dec.Decode(&extra); err != io.EOF {
		return "", errors.New("unexpected trailing JSON token")
	}
	if err := writeCanonical(&out, parsed); err != nil {
		return "", err
	}
	return out.String(), nil
}

func writeCanonical(buf *bytes.Buffer, v any) error {
	switch val := v.(type) {
	case nil:
		buf.WriteString("null")
	case bool:
		buf.WriteString(strconv.FormatBool(val))
	case json.Number:
		if s := val.String(); s == "-0" {
			buf.WriteByte('0')
		} else {
			buf.WriteString(s)
		}
	case string:
		writeJSONString(buf, val)
	case []any:
		buf.WriteByte('[')
		for i, item := range val {
			if i > 0 {
				buf.WriteByte(',')
			}
			if err := writeCanonical(buf, item); err != nil {
				return err
			}
		}
		buf.WriteByte(']')
	case map[string]any:
		keys := make([]string, 0, len(val))
		for k := range val {
			keys = append(keys, k)
		}
		slices.SortFunc(keys, compareUTF16)
		buf.WriteByte('{')
		for i, k := range keys {
			if i > 0 {
				buf.WriteByte(',')
			}
			writeJSONString(buf, k)
			buf.WriteByte(':')
			if err := writeCanonical(buf, val[k]); err != nil {
				return err
			}
		}
		buf.WriteByte('}')
	default:
		return fmt.Errorf("unsupported canonical JSON type %T", v)
	}
	return nil
}

func writeJSONString(buf *bytes.Buffer, s string) {
	const hexDigits = "0123456789abcdef"
	buf.WriteByte('"')
	for i := 0; i < len(s); i++ {
		switch c := s[i]; c {
		case '"', '\\':
			buf.WriteByte('\\')
			buf.WriteByte(c)
		case '\b':
			buf.WriteString(`\b`)
		case '\f':
			buf.WriteString(`\f`)
		case '\n':
			buf.WriteString(`\n`)
		case '\r':
			buf.WriteString(`\r`)
		case '\t':
			buf.WriteString(`\t`)
		default:
			if c < 0x20 {
				buf.WriteString(`\u00`)
				buf.WriteByte(hexDigits[c>>4])
				buf.WriteByte(hexDigits[c&0x0f])
			} else {
				buf.WriteByte(c)
			}
		}
	}
	buf.WriteByte('"')
}

func compareUTF16(a, b string) int {
	for i := 0; i < len(a); i++ {
		if a[i] >= 0x80 {
			return slices.Compare(utf16.Encode([]rune(a)), utf16.Encode([]rune(b)))
		}
	}
	for i := 0; i < len(b); i++ {
		if b[i] >= 0x80 {
			return slices.Compare(utf16.Encode([]rune(a)), utf16.Encode([]rune(b)))
		}
	}
	return strings.Compare(a, b)
}

func Hash(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func Digest(v any) (string, error) {
	c, err := CanonicalJSON(v)
	if err != nil {
		return "", err
	}
	return Hash(c), nil
}

func StorageKey(workspaceID string) string          { return "workspace-" + Hash(workspaceID) }
func ThreadBindingKey(threadID string) string       { return ThreadBindingKeyPrefix + Hash(threadID) }
func WorkOwnerKey(workID string) string             { return "work-owner-v1-" + Hash(workID) }
func WorkGroupKey(workID string) string             { return "work-group-v1-" + Hash(workID) }
func AuditDeliveryKey(auditEventID string) string   { return "audit-delivery-v1-" + Hash(auditEventID) }
func OperationJournalKey(workspaceID string) string { return "sap-operations-v1-" + Hash(workspaceID) }

// GatewayURL validates and normalizes an SAP gateway URL, matching gatewayUrl() in JS.
func GatewayURL(raw string, legacy bool) (string, error) {
	trimmed := strings.TrimSpace(raw)
	u, err := url.Parse(trimmed)
	if trimmed == "" || err != nil || u.Scheme == "" || u.Host == "" || u.Opaque != "" {
		return "", errors.New("Укажите URL шлюза sap-mcp.")
	}
	scheme, host := strings.ToLower(u.Scheme), strings.ToLower(u.Hostname())
	if host == "" {
		return "", errors.New("Укажите URL шлюза sap-mcp.")
	}
	loopback := host == "localhost" || host == "127.0.0.1" || host == "::1"
	if (scheme != "https" && !(loopback && scheme == "http")) ||
		u.User != nil || u.RawQuery != "" || u.Fragment != "" || (!legacy && strings.ContainsAny(raw, "?#")) {
		return "", errors.New("Укажите HTTPS URL sap-mcp без учётных данных, параметров и фрагмента.")
	}
	u.Scheme = scheme
	port := u.Port()
	if (scheme == "https" && port == "443") || (scheme == "http" && port == "80") {
		port = ""
	}
	switch {
	case port != "":
		u.Host = net.JoinHostPort(host, port)
	case strings.Contains(host, ":"):
		u.Host = "[" + host + "]"
	default:
		u.Host = host
	}
	if u.Path == "" {
		u.Path = "/"
	}
	if legacy {
		return strings.TrimSuffix(u.String(), "/"), nil
	}
	return strings.TrimRight(u.String(), "/"), nil
}

func ProfileRoute(id, system, client, baseURL string) (Route, error) {
	if !identPattern.MatchString(id) || !identPattern.MatchString(system) || !clientPattern.MatchString(client) {
		return Route{}, errors.New("A bound SAP profile is required.")
	}
	norm, err := GatewayURL(baseURL, false)
	if err != nil {
		return Route{}, err
	}
	return Route{ID: id, System: system, Client: client, BaseURL: norm}, nil
}

func DestinationDigest(system, client, baseURL string) (string, error) {
	if !identPattern.MatchString(system) || !clientPattern.MatchString(client) {
		return "", errors.New("A bound SAP destination is required.")
	}
	norm, err := GatewayURL(baseURL, false)
	if err != nil {
		return "", err
	}
	return Digest(Destination{System: system, Client: client, BaseURL: norm})
}

func journalKey(prefix, baseURL, system, client, name string) (string, error) {
	norm, err := GatewayURL(baseURL, false)
	if err != nil {
		return "", err
	}
	d, err := Digest([]any{norm, system, client, name})
	if err != nil {
		return "", err
	}
	return prefix + d, nil
}

func ClassKey(baseURL, system, client, name string) (string, error) {
	return journalKey("method-publish-", baseURL, system, client, name)
}

func SourceJournalKey(baseURL, system, client, object string) (string, error) {
	return journalKey("source-publish-", baseURL, system, client, object)
}
