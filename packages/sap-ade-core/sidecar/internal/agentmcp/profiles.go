package agentmcp

import (
	"fmt"
	"sap-ade-sidecar/internal/protocol"
	"slices"
	"strings"
)

type RoleProfile string

const (
	ProfileFull        RoleProfile = "full"
	ProfileReadOnly    RoleProfile = "read-only"
	ProfileAbapAuthor  RoleProfile = "abap-author"
	ProfileCTSOps      RoleProfile = "cts-ops"
	DefaultRoleProfile             = ProfileFull
)

var (
	AllRoleProfiles = []RoleProfile{ProfileFull, ProfileReadOnly, ProfileAbapAuthor, ProfileCTSOps}
	profileToolSets map[RoleProfile]map[string]struct{}
)

func initProfiles() {
	ro := make([]string, 0, len(toolCatalogOrder))
	for _, e := range toolCatalogOrder {
		if e.readOnlyHint {
			ro = append(ro, e.name)
		}
	}
	orders := map[RoleProfile][]string{
		ProfileFull:       AgentToolNames(),
		ProfileReadOnly:   ro,
		ProfileAbapAuthor: strings.Fields("sap_task_context sap_bind_system sap_search sap_read_source sap_checkout sap_check sap_run_unit_tests sap_table_definition sap_table_data sap_where_used sap_definition sap_source_search sap_outline sap_class_overview sap_format sap_read_message_class sap_context_pack sap_transports sap_atc sap_dataset_fetch sap_dataset_transform sap_query_benchmark sap_report_bug sap_pr_commit sap_pr_update sap_pr_status"),
		ProfileCTSOps:     strings.Fields("sap_task_context sap_search sap_bind_transport sap_transports sap_operation_read sap_table_definition sap_atc sap_report_bug sap_pr_status"),
	}
	profileToolSets = make(map[RoleProfile]map[string]struct{}, len(orders))
	for p, names := range orders {
		set := make(map[string]struct{}, len(names)+len(passthroughCatalogOrder))
		for _, n := range names {
			set[n] = struct{}{}
		}
		for _, e := range passthroughCatalogOrder {
			if p == ProfileFull || p == ProfileAbapAuthor || (p == ProfileReadOnly && e.readOnlyHint) || (p == ProfileCTSOps && e.allowCTSOps) {
				set[e.name] = struct{}{}
			}
		}
		profileToolSets[p] = set
	}
}
func NormalizeRoleProfile(v string, fb ...RoleProfile) (RoleProfile, error) {
	def := DefaultRoleProfile
	if len(fb) > 0 && fb[0] != "" {
		def = fb[0]
	}
	if trim(v) == "" {
		return def, nil
	}
	p := RoleProfile(strings.ToLower(trim(v)))
	if _, ok := profileToolSets[p]; ok {
		return p, nil
	}
	return "", fmt.Errorf("Unsupported SAP ADE MCP role profile: %s. Expected one of: full, read-only, abap-author, cts-ops.", v)
}
func IsToolAllowedInProfile(name string, p RoleProfile) bool {
	n, err := NormalizeRoleProfile(string(p))
	_, ok := profileToolSets[n][name]
	return err == nil && (n == ProfileFull || ok)
}
func ListTools(p RoleProfile) ([]protocol.McpToolDescriptor, error) {
	n, err := NormalizeRoleProfile(string(p))
	if err != nil {
		return nil, err
	}
	defs := AllToolDescriptors()
	if n == ProfileFull {
		return defs, nil
	}
	return slices.DeleteFunc(defs, func(d protocol.McpToolDescriptor) bool { _, ok := profileToolSets[n][d.Name]; return !ok }), nil
}
