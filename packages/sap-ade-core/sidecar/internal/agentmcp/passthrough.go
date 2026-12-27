package agentmcp

import (
	"errors"
	"fmt"
	"slices"
	"strings"

	"sap-ade-sidecar/internal/operations/spec"
	"sap-ade-sidecar/internal/protocol"
)

type UpstreamToolDescriptor struct {
	Name, Description string
	InputSchema       jObj
}
type passthroughRoute struct{ value, upstream, policyOp string }
type passthroughToolEntry struct {
	name, description, discriminator, taskSupport string
	readOnlyHint, allowCTSOps, sandboxExecute     bool
	routes                                        []passthroughRoute
	props                                         jObj
}

var (
	passthroughCatalogOrder []passthroughToolEntry
	passthroughCatalogByKey map[string]*passthroughToolEntry
	passthroughByUpstream   map[string]*passthroughToolEntry
	passthroughOutputSchema jObj
)

func ptProps(specStr string, readOnly bool) jObj {
	m := jObj{"targetEnv": jStr(10, `^(?i)(DEV|DEV_DATA|SAND|SANDBOX|SBX|TEST|PRD|PROD|QAS)$`)}
	if readOnly {
		m["profileId"] = jStr(128, `^[^\s\x00-\x1f\x7f]+$`)
	}
	for _, tok := range strings.Fields(specStr) {
		k, typ, _ := strings.Cut(tok, ":")
		switch typ {
		case "i":
			m[k] = jInt(1, 500)
		case "b":
			m[k] = jBool()
		case "o":
			m[k] = jObj{"type": "object"}
		case "[o]":
			m[k] = jArr(jObj{"type": "object"}, 1, 20)
		default:
			if inner, ok := strings.CutPrefix(typ, "e("); ok {
				m[k] = jEnum(strings.Split(strings.TrimSuffix(inner, ")"), "|")...)
			} else {
				m[k] = jStr(160, "")
			}
		}
	}
	return m
}
func initPassthroughCatalog() {
	passthroughCatalogOrder = []passthroughToolEntry{
		{name: "sap_system_info", description: "Read SAP system metadata, release, components, and client info.", readOnlyHint: true, allowCTSOps: true, routes: []passthroughRoute{{"", "system_info", "sap_system_info"}}, props: ptProps("", true)},
		{name: "sap_read_change_documents", description: "Read SAP change documents (CDHDR/CDPOS).", readOnlyHint: true, taskSupport: "optional", routes: []passthroughRoute{{"", "read_change_documents", "sap_read_change_documents"}}, props: ptProps("objectClass objectId userName dateFrom dateTo limit:i", true)},
		{name: "sap_dumps", discriminator: "action", description: "Inspect ST22 short dumps: action=\"list\" or \"read\".", readOnlyHint: true, taskSupport: "optional", routes: []passthroughRoute{{"list", "list_dumps", "sap_list_dumps"}, {"read", "read_dump", "sap_read_dump"}}, props: ptProps("action:e(list|read) date dateFrom dateTo user program exception limit:i dumpId id", true)},
		{name: "sap_enhancements", discriminator: "action", description: "Inspect enhancements/BAdIs (SE18/SE19/ENHO): action=\"search\"|\"spot\"|\"implementation\"|\"object\".", readOnlyHint: true, routes: []passthroughRoute{{"search", "search_enhancements", "sap_search_enhancements"}, {"spot", "read_enhancement_spot", "sap_read_enhancement_spot"}, {"implementation", "read_enhancement_implementation", "sap_read_enhancement_implementation"}, {"object", "get_object_enhancements", "sap_get_object_enhancements"}}, props: ptProps("action:e(search|spot|implementation|object) query packageName spotName enhancementName objectType objectName limit:i", true)},
		{name: "sap_roles", discriminator: "action", description: "Inspect PFCG roles (AGR_*): action=\"search\"|\"read\"|\"user_roles\".", readOnlyHint: true, routes: []passthroughRoute{{"search", "search_roles", "sap_search_roles"}, {"read", "read_role", "sap_read_role"}, {"user_roles", "list_user_roles", "sap_list_user_roles"}}, props: ptProps("action:e(search|read|user_roles) query roleName userName includeExpired:b limit:i", true)},
		{name: "sap_long_texts", discriminator: "action", description: "Inspect SAPscript long texts (STXH/STXL): action=\"search\" or \"read\".", readOnlyHint: true, routes: []passthroughRoute{{"search", "search_long_texts", "sap_search_long_texts"}, {"read", "read_long_text", "sap_read_long_text"}}, props: ptProps("action:e(search|read) object id name language limit:i", true)},
		{name: "sap_object_history", discriminator: "mode", description: "Inspect VRSD repository history: mode=\"versions\" or \"diff\".", readOnlyHint: true, allowCTSOps: true, routes: []passthroughRoute{{"versions", "get_object_versions", "sap_get_object_versions"}, {"diff", "get_object_diff", "sap_get_object_diff"}}, props: ptProps("mode:e(versions|diff) type name version1 version2", true)},
		{name: "sap_interface", discriminator: "kind", description: "Inspect callable signatures: kind=\"method\" (class method) or \"rfc\" (function module).", readOnlyHint: true, routes: []passthroughRoute{{"method", "get_method_interface", "sap_get_method_interface"}, {"rfc", "get_rfc_interface", "sap_get_rfc_interface"}}, props: ptProps("kind:e(method|rfc) className methodName functionName", true)},
		{name: "sap_sandbox_call", discriminator: "kind", description: "DEV-only non-committing (commit: false) sandbox calls: kind=\"abap\" or \"fm\".", sandboxExecute: true, taskSupport: "optional", routes: []passthroughRoute{{"abap", "call_abap", "sap_call_abap"}, {"fm", "execute_function_module", "sap_execute_function_module"}}, props: ptProps("kind:e(abap|fm) className methodName steps:[o] functionName importing:o changing:o tables:o commit:b", false)},
	}
	passthroughOutputSchema = wrapToolOutputSchema(jObj{"type": "object", "additionalProperties": true})
	passthroughCatalogByKey, passthroughByUpstream = make(map[string]*passthroughToolEntry, len(passthroughCatalogOrder)), make(map[string]*passthroughToolEntry, len(passthroughCatalogOrder)*2)
	for i := range passthroughCatalogOrder {
		e := &passthroughCatalogOrder[i]
		passthroughCatalogByKey[e.name] = e
		for _, rt := range e.routes {
			passthroughByUpstream[rt.upstream] = e
		}
	}
}
func PassthroughToolNames() []string {
	out := make([]string, len(passthroughCatalogOrder))
	for i, e := range passthroughCatalogOrder {
		out[i] = e.name
	}
	return out
}
func IsPassthroughTool(name string) bool { _, ok := passthroughCatalogByKey[name]; return ok }
func isSandboxExecuteTool(name string) bool {
	e, ok := passthroughCatalogByKey[name]
	return ok && e.sandboxExecute
}
func PassthroughUpstreamName(name string) (string, bool) {
	if e, ok := passthroughCatalogByKey[name]; ok && len(e.routes) == 1 {
		return e.routes[0].upstream, true
	}
	s, ok := lookupSpec(name, spec.SurfaceMCPPassthrough)
	return s.UpstreamName, ok && s.UpstreamName != ""
}
func ResolvePassthroughRoute(tool string, args jObj) (upstream, policyOp, disc string, ok bool) {
	e := passthroughCatalogByKey[tool]
	if e == nil {
		return "", "", "", false
	}
	if e.discriminator == "" {
		return e.routes[0].upstream, e.routes[0].policyOp, "", true
	}
	val := strings.TrimSpace(stringFromMap(args, e.discriminator))
	for _, rt := range e.routes {
		if rt.value == val {
			return rt.upstream, rt.policyOp, e.discriminator, true
		}
	}
	return "", "", e.discriminator, false
}
func BuildPassthroughDescriptors(upstream []UpstreamToolDescriptor) []protocol.McpToolDescriptor {
	byUp := map[string]UpstreamToolDescriptor{}
	for _, u := range upstream {
		if n := strings.TrimSpace(u.Name); passthroughByUpstream[n] != nil {
			byUp[n] = u
		}
	}
	var out []protocol.McpToolDescriptor
	for i := range passthroughCatalogOrder {
		e, avail, matched := &passthroughCatalogOrder[i], []string(nil), []passthroughRoute(nil)
		for _, rt := range e.routes {
			if _, ok := byUp[rt.upstream]; ok {
				matched, avail = append(matched, rt), append(avail, rt.value)
			}
		}
		if len(matched) == 0 {
			continue
		}
		props, req := cloneSchemaMap(e.props), []string{}
		if e.discriminator != "" {
			req, mapOf(props[e.discriminator])["enum"] = []string{e.discriminator}, avail
		}
		for _, rt := range matched {
			for k, v := range mapOf(byUp[rt.upstream].InputSchema["properties"]) {
				if k != e.discriminator && props[k] == nil {
					props[k] = cloneSchemaValue(v)
				}
			}
		}
		desc := protocol.McpToolDescriptor{Name: e.name, Description: e.description, InputSchema: jObj{"type": "object", "properties": props, "required": req}, OutputSchema: cloneSchemaMap(passthroughOutputSchema), Annotations: jObj{"readOnlyHint": e.readOnlyHint, "destructiveHint": false}}
		if e.taskSupport != "" {
			desc.Execution = &protocol.McpToolExecution{TaskSupport: e.taskSupport}
		}
		out = append(out, desc)
	}
	return out
}
func validatePassthroughArgs(name string, args jObj) error {
	e := passthroughCatalogByKey[name]
	if args == nil {
		return fmt.Errorf("invalid arguments for %s: expected object", name)
	}
	if err := walkStrings(args, "", func(k, s string) error {
		return pick(strings.IndexByte(k, 0) >= 0 || strings.IndexByte(s, 0) >= 0, errors.New("disallowed NUL byte"), nil)
	}); err != nil {
		return fmt.Errorf("invalid arguments for %s: %w", name, err)
	}
	if e.discriminator != "" {
		allowed := make([]string, len(e.routes))
		for i, rt := range e.routes {
			allowed[i] = rt.value
		}
		if val, ok := args[e.discriminator].(string); !ok || !slices.Contains(allowed, val) {
			return fmt.Errorf("invalid arguments for %s: property %q must be one of [%s]", name, e.discriminator, strings.Join(allowed, ", "))
		}
	}
	return nil
}
