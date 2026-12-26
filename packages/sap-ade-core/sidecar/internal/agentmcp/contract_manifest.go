package agentmcp

import (
	"encoding/json"
	"fmt"
	"sap-ade-sidecar/internal/codeexec"
	"sap-ade-sidecar/internal/protocol"
	"slices"
	"sort"
)

const (
	MCPToolsContractSchemaVersion = 1
	ToolAudienceAgent             = "agent"
	ToolAudienceAppOnly           = "app-only"
)

var ForbiddenForAgentTools = []string{"sap_pr_merge"}

type MCPToolsContract struct {
	SchemaVersion     int               `json:"schemaVersion"`
	Limits            MCPContractLimits `json:"limits"`
	ForbiddenForAgent []string          `json:"forbiddenForAgent"`
	Tools             []MCPContractTool `json:"tools"`
}
type MCPContractLimits struct {
	PRCommitMaxSteps              int `json:"prCommitMaxSteps"`
	PRCommitMaxPaths              int `json:"prCommitMaxPaths"`
	PRCommitMaxTitleChars         int `json:"prCommitMaxTitleChars"`
	PRCommitMaxCommitBodyChars    int `json:"prCommitMaxCommitBodyChars"`
	PRCommitMaxPrBodyChars        int `json:"prCommitMaxPrBodyChars"`
	PRCommitMaxMessageChars       int `json:"prCommitMaxMessageChars"`
	PRCommitMaxPathChars          int `json:"prCommitMaxPathChars"`
	PRCommitMaxTransportDescChars int `json:"prCommitMaxTransportDescChars"`
	CodeExecMaxCallSteps          int `json:"codeExecMaxCallSteps"`
	CodeExecMinPurposeRunes       int `json:"codeExecMinPurposeRunes"`
	CodeExecMaxPurposeRunes       int `json:"codeExecMaxPurposeRunes"`
	CodeExecMinTimeoutMs          int `json:"codeExecMinTimeoutMs"`
	CodeExecMaxTimeoutMs          int `json:"codeExecMaxTimeoutMs"`
	CodeExecDefaultTimeoutMs      int `json:"codeExecDefaultTimeoutMs"`
	MaxFrameBytes                 int `json:"maxFrameBytes"`
	StructuredContentLimitBytes   int `json:"structuredContentLimitBytes"`
}
type MCPContractTool struct {
	Name           string                         `json:"name"`
	Description    string                         `json:"description"`
	Source         string                         `json:"source"`
	Audience       string                         `json:"audience"`
	ReadOnly       bool                           `json:"readOnly"`
	SupportsDryRun bool                           `json:"supportsDryRun"`
	Eager          bool                           `json:"eager"`
	TaskSupport    string                         `json:"taskSupport,omitempty"`
	RoleProfiles   []string                       `json:"roleProfiles"`
	Annotations    map[string]any                 `json:"annotations,omitempty"`
	Meta           map[string]any                 `json:"meta,omitempty"`
	InputSchema    map[string]any                 `json:"inputSchema"`
	RequiredFields []string                       `json:"requiredFields"`
	Properties     map[string]MCPContractProperty `json:"properties"`
}
type MCPContractProperty struct {
	Type                 string                         `json:"type,omitempty"`
	AnyOfTypes           []string                       `json:"anyOfTypes,omitempty"`
	Enum                 []string                       `json:"enum,omitempty"`
	MinLength            *int                           `json:"minLength,omitempty"`
	MaxLength            *int                           `json:"maxLength,omitempty"`
	MinItems             *int                           `json:"minItems,omitempty"`
	MaxItems             *int                           `json:"maxItems,omitempty"`
	Minimum              *int64                         `json:"minimum,omitempty"`
	Maximum              *int64                         `json:"maximum,omitempty"`
	Pattern              string                         `json:"pattern,omitempty"`
	Items                *MCPContractProperty           `json:"items,omitempty"`
	RequiredFields       []string                       `json:"requiredFields,omitempty"`
	Properties           map[string]MCPContractProperty `json:"properties,omitempty"`
	AdditionalProperties *bool                          `json:"additionalProperties,omitempty"`
}

func BuildMCPToolsContract() MCPToolsContract {
	seen, tools, stubs := map[string]bool{}, make([]MCPContractTool, 0, 48), []UpstreamToolDescriptor(nil)
	for _, e := range passthroughCatalogOrder {
		for _, rt := range e.routes {
			stubs = append(stubs, UpstreamToolDescriptor{Name: rt.upstream, Description: e.description})
		}
	}
	for _, grp := range []struct {
		src   string
		descs []protocol.McpToolDescriptor
	}{{"built-in", AllToolDescriptors()}, {"code-exec", CodeExecToolDescriptors()}, {"passthrough", BuildPassthroughDescriptors(stubs)}} {
		for _, d := range grp.descs {
			if seen[d.Name] {
				panic(fmt.Sprintf("agentmcp: duplicate tool %q", d.Name))
			}
			seen[d.Name], tools = true, append(tools, contractToolFromDescriptor(d, grp.src))
		}
	}
	sort.Slice(tools, func(i, j int) bool { return tools[i].Name < tools[j].Name })
	forbidden := slices.Clone(ForbiddenForAgentTools)
	sort.Strings(forbidden)
	return MCPToolsContract{
		MCPToolsContractSchemaVersion,
		MCPContractLimits{PRCommitMaxSteps, PRCommitMaxPaths, PRCommitMaxTitleChars, PRCommitMaxCommitBodyChars, PRCommitMaxPrBodyChars, PRCommitMaxMessageChars, PRCommitMaxPathChars, PRCommitMaxTransportDescChars, codeexec.MaxCallSteps, codeexec.MinPurposeRunes, codeexec.MaxPurposeRunes, codeexec.MinTimeoutMs, codeexec.MaxTimeoutMs, codeexec.DefaultTimeoutMs, MaxFrameBytes, StructuredContentLimitBytes},
		forbidden, tools,
	}
}
func MarshalMCPToolsContractJSON() ([]byte, error) {
	return marshalJSON(BuildMCPToolsContract(), true)
}
func contractToolFromDescriptor(desc protocol.McpToolDescriptor, source string) MCPContractTool {
	ann, meta, inSchema := cloneSchemaMap(mapOf(desc.Annotations)), cloneSchemaMap(desc.Meta), cloneSchemaMap(mapOf(desc.InputSchema))
	inSchema = pick(inSchema == nil, jObj{"type": "object", "properties": jObj{}}, inSchema)
	req, props := nonNilStrs(extractStringSlice(inSchema["required"])), extractContractProperties(inSchema["properties"])
	sort.Strings(req)
	profiles := []string{}
	for _, p := range AllRoleProfiles {
		if (IsCodeExecTool(desc.Name) && isCodeExecToolAllowedInProfile(desc.Name, p)) || (!IsCodeExecTool(desc.Name) && IsToolAllowedInProfile(desc.Name, p)) {
			profiles = append(profiles, string(p))
		}
	}
	vis := extractStringSlice(mapOf(desc.Meta["ui"])["visibility"])
	return MCPContractTool{desc.Name, desc.Description, source, pick(slices.Contains(vis, "app") && !slices.Contains(vis, "model"), ToolAudienceAppOnly, ToolAudienceAgent), boolFromMap(ann, "readOnlyHint"), SupportsDryRun(desc.Name), IsEagerTool(desc.Name), derefOr(desc.Execution, protocol.McpToolExecution{}).TaskSupport, profiles, ann, meta, inSchema, req, pick(props == nil, map[string]MCPContractProperty{}, props)}
}
func extractContractProperties(raw any) map[string]MCPContractProperty {
	pm := mapOf(raw)
	if len(pm) == 0 {
		return nil
	}
	out := make(map[string]MCPContractProperty, len(pm))
	for name, val := range pm {
		if m := mapOf(val); m != nil {
			var p MCPContractProperty
			if b, err := marshalJSON(m, false); err == nil {
				_ = json.Unmarshal(b, &p)
			}
			p.Properties, p.Items = extractContractProperties(m["properties"]), nil
			if it := mapOf(m["items"]); it != nil {
				ip := extractContractProperties(jObj{"x": it})["x"]
				p.Items = &ip
			}
			for _, b := range slices.Concat(extractAnySlice(m["anyOf"])) {
				if bt := stringFromMap(mapOf(b), "type"); bt != "" {
					p.AnyOfTypes = append(p.AnyOfTypes, bt)
				}
			}
			if req := extractStringSlice(m["required"]); len(req) > 0 {
				sort.Strings(req)
				p.RequiredFields = req
			}
			out[name] = p
		}
	}
	return out
}
func extractAnySlice(v any) []any { a, _ := v.([]any); return a }
func extractStringSlice(raw any) []string {
	if s, ok := raw.([]string); ok {
		return slices.Clone(s)
	}
	if a, ok := raw.([]any); ok {
		out := make([]string, 0, len(a))
		for _, it := range a {
			if s, ok := it.(string); ok {
				out = append(out, s)
			}
		}
		return out
	}
	return nil
}
