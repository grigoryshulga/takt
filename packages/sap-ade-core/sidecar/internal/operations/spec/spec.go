package spec

import (
	"slices"
	"strings"
)

type (
	PolicyCategory string
	CTSPolicy      string
	Verifiability  string
	OperationKind  string
	Surface        string
	Environment    string
	PRDCapability  string
)

const (
	PolicyRead                 PolicyCategory = "read"
	PolicyDryRun               PolicyCategory = "dryRun"
	PolicyLocal                PolicyCategory = "local"
	PolicyWrite                PolicyCategory = "write"
	PolicyCTS                  PolicyCategory = "cts"
	PolicyDestructive          PolicyCategory = "destructive"
	CTSE071Required            CTSPolicy      = "e071_required"
	CTSLocalTmpAllowed         CTSPolicy      = "local_tmp_allowed"
	CTSNonE071Buffer           CTSPolicy      = "non_e071_buffer"
	CTSE070Transport           CTSPolicy      = "e070_transport"
	CTSNone                    CTSPolicy      = "none"
	VerifiabilityVerifiable    Verifiability  = "verifiable"
	VerifiabilityUnverifiable  Verifiability  = "unverifiable"
	VerifiabilityNotApplicable Verifiability  = "not_applicable"
	KindSAPMutation            OperationKind  = "sap_mutation"
	KindSAPPreview             OperationKind  = "sap_preview"
	KindSAPRead                OperationKind  = "sap_read"
	KindMCPTool                OperationKind  = "mcp_tool"
	KindMCPPassthrough         OperationKind  = "mcp_passthrough"
	KindCodeExec               OperationKind  = "code_exec"
	KindLegacyPRStep           OperationKind  = "legacy_pr_step"
	SurfaceSAPCatalog          Surface        = "sap_catalog"
	SurfaceMCPBuiltIn          Surface        = "mcp_builtin"
	SurfaceMCPPassthrough      Surface        = "mcp_passthrough"
	SurfaceMCPCodeExec         Surface        = "mcp_code_exec"
	SurfacePRStep              Surface        = "pr_step"
	EnvDEV                     Environment    = "DEV"
	EnvDevData                 Environment    = "DEV_DATA"
	EnvSAND                    Environment    = "SAND"
	EnvTEST                    Environment    = "TEST"
	EnvPRD                     Environment    = "PRD"
	CapNone                    PRDCapability  = ""
	CapST22Dumps               PRDCapability  = "st22Dumps"
	CapSTMSStatus              PRDCapability  = "stmsStatus"
	CapSE16Read                PRDCapability  = "se16Read"
	CapReadSource              PRDCapability  = "readSource"
)

func (c PolicyCategory) IsValid() bool {
	return slices.Contains([]PolicyCategory{PolicyRead, PolicyDryRun, PolicyLocal, PolicyWrite, PolicyCTS, PolicyDestructive}, c)
}
func (p CTSPolicy) IsValid() bool {
	return slices.Contains([]CTSPolicy{CTSE071Required, CTSLocalTmpAllowed, CTSNonE071Buffer, CTSE070Transport, CTSNone}, p)
}
func (v Verifiability) IsValid() bool {
	return slices.Contains([]Verifiability{VerifiabilityVerifiable, VerifiabilityUnverifiable, VerifiabilityNotApplicable}, v)
}
func (k OperationKind) IsValid() bool {
	return slices.Contains([]OperationKind{KindSAPMutation, KindSAPPreview, KindSAPRead, KindMCPTool, KindMCPPassthrough, KindCodeExec, KindLegacyPRStep}, k)
}
func (s Surface) IsValid() bool {
	return slices.Contains([]Surface{SurfaceSAPCatalog, SurfaceMCPBuiltIn, SurfaceMCPPassthrough, SurfaceMCPCodeExec, SurfacePRStep}, s)
}
func (e Environment) IsValid() bool {
	return slices.Contains([]Environment{EnvDEV, EnvDevData, EnvSAND, EnvTEST, EnvPRD}, e)
}
func (c PRDCapability) IsValid() bool {
	return slices.Contains([]PRDCapability{CapNone, CapST22Dumps, CapSTMSStatus, CapSE16Read, CapReadSource}, c)
}

type OperationSpec struct {
	Name, PreviewTool, UnverifiableReason, TaskSupport, UpstreamName                                                             string
	Kind                                                                                                                         OperationKind
	Surfaces                                                                                                                     []Surface
	PolicyCategory, WritePolicyCategory                                                                                          PolicyCategory
	CTSPolicy                                                                                                                    CTSPolicy
	Verifiability                                                                                                                Verifiability
	MutatesSAP, LifecycleAction, DestructiveLifecycle, FastPathVerified, BatchAllowed, SandboxExecute, CodeExec, MCPReadOnlyHint bool
	SupportsDryRun, Eager, HasOutputSchema                                                                                       bool
	ObjectTypes                                                                                                                  []string
	SupportedEnvs                                                                                                                []Environment
	PRDCapability                                                                                                                PRDCapability
}

func (s OperationSpec) Clone() OperationSpec {
	s.Surfaces, s.ObjectTypes, s.SupportedEnvs = slices.Clone(s.Surfaces), slices.Clone(s.ObjectTypes), slices.Clone(s.SupportedEnvs)
	return s
}
func (s OperationSpec) HasSurface(surface Surface) bool { return slices.Contains(s.Surfaces, surface) }
func (s OperationSpec) SupportsEnv(env Environment) bool {
	return slices.Contains(s.SupportedEnvs, env)
}
func (s OperationSpec) EffectivePolicyCategory(dryRun, write bool) PolicyCategory {
	if dryRun {
		return PolicyDryRun
	}
	if write && s.WritePolicyCategory != "" {
		return s.WritePolicyCategory
	}
	return s.PolicyCategory
}
func (s OperationSpec) UnverifiableDiagnosticReason() (string, bool) {
	if s.Verifiability != VerifiabilityUnverifiable || s.UnverifiableReason == "" {
		return "", false
	}
	return "unverifiable_mutation_outcome:" + normalizeName(s.Name) + ":" + s.UnverifiableReason, true
}

type Catalog struct {
	ordered []OperationSpec
	byName  map[string]int
}

func newCatalog(entries []OperationSpec) *Catalog {
	ordered, byName := make([]OperationSpec, len(entries)), make(map[string]int, len(entries))
	for i, e := range entries {
		norm := normalizeName(e.Name)
		if norm == "" {
			panic("operations/spec: empty operation name in catalog")
		}
		if _, dup := byName[norm]; dup {
			panic("operations/spec: duplicate operation name in catalog: " + norm)
		}
		cp := e.Clone()
		cp.Name, ordered[i], byName[norm] = norm, cp, i
	}
	return &Catalog{ordered: ordered, byName: byName}
}

func normalizeName(name string) string { return strings.ToLower(strings.TrimSpace(name)) }
func (c *Catalog) Len() int            { return len(c.ordered) }
func (c *Catalog) Lookup(name string) (OperationSpec, bool) {
	if idx, ok := c.byName[normalizeName(name)]; ok {
		return c.ordered[idx].Clone(), true
	}
	return OperationSpec{}, false
}
func (c *Catalog) All() []OperationSpec {
	out := make([]OperationSpec, len(c.ordered))
	for i := range c.ordered {
		out[i] = c.ordered[i].Clone()
	}
	return out
}
func (c *Catalog) Filter(pred func(OperationSpec) bool) []OperationSpec {
	var out []OperationSpec
	for i := range c.ordered {
		if pred(c.ordered[i]) {
			out = append(out, c.ordered[i].Clone())
		}
	}
	return out
}

func (c *Catalog) Mutations() []OperationSpec {
	return c.Filter(func(s OperationSpec) bool { return s.MutatesSAP && s.HasSurface(SurfaceSAPCatalog) })
}
func (c *Catalog) AllSAPMutations() []OperationSpec {
	return c.Filter(func(s OperationSpec) bool { return s.MutatesSAP })
}
func (c *Catalog) LifecycleMutations() []OperationSpec {
	return c.Filter(func(s OperationSpec) bool { return s.LifecycleAction })
}
func (c *Catalog) DestructiveLifecycleMutations() []OperationSpec {
	return c.Filter(func(s OperationSpec) bool { return s.DestructiveLifecycle })
}
func (c *Catalog) FastPathMutations() []OperationSpec {
	return c.Filter(func(s OperationSpec) bool { return s.FastPathVerified })
}
func (c *Catalog) BatchMutations() []OperationSpec {
	return c.Filter(func(s OperationSpec) bool { return s.BatchAllowed })
}
func (c *Catalog) SandboxExecute() []OperationSpec {
	return c.Filter(func(s OperationSpec) bool { return s.SandboxExecute })
}
func (c *Catalog) Unverifiable() []OperationSpec {
	return c.Filter(func(s OperationSpec) bool { return s.Verifiability == VerifiabilityUnverifiable })
}
func (c *Catalog) NonE071() []OperationSpec {
	return c.Filter(func(s OperationSpec) bool { return s.CTSPolicy == CTSNonE071Buffer })
}
func (c *Catalog) BySurface(surface Surface) []OperationSpec {
	return c.Filter(func(s OperationSpec) bool { return s.HasSurface(surface) })
}
func (c *Catalog) ByKind(kind OperationKind) []OperationSpec {
	return c.Filter(func(s OperationSpec) bool { return s.Kind == kind })
}
func (c *Catalog) MCPBuiltIn() []OperationSpec     { return c.BySurface(SurfaceMCPBuiltIn) }
func (c *Catalog) MCPPassthrough() []OperationSpec { return c.BySurface(SurfaceMCPPassthrough) }
func (c *Catalog) MCPCodeExec() []OperationSpec    { return c.BySurface(SurfaceMCPCodeExec) }
func (c *Catalog) ReadOnly() []OperationSpec {
	return c.Filter(func(s OperationSpec) bool {
		return !s.MutatesSAP && !s.SandboxExecute && !s.CodeExec && (s.PolicyCategory == PolicyRead || s.PolicyCategory == PolicyDryRun) && (s.HasSurface(SurfaceSAPCatalog) || s.MCPReadOnlyHint)
	})
}

func Registry() *Catalog                       { return defaultCatalog }
func Lookup(name string) (OperationSpec, bool) { return defaultCatalog.Lookup(name) }
func All() []OperationSpec                     { return defaultCatalog.All() }
func Mutations() []OperationSpec               { return defaultCatalog.Mutations() }
func ReadOnly() []OperationSpec                { return defaultCatalog.ReadOnly() }
func Unverifiable() []OperationSpec            { return defaultCatalog.Unverifiable() }

func UnverifiableMutations() []string {
	items := defaultCatalog.Unverifiable()
	out := make([]string, len(items))
	for i, s := range items {
		out[i] = s.Name
	}
	slices.Sort(out)
	return out
}
func matchLookup(name string, exact bool, pred func(OperationSpec) bool) bool {
	s, ok := defaultCatalog.Lookup(name)
	return ok && (!exact || s.Name == name) && pred(s)
}
func IsVerifiable(name string) bool {
	return matchLookup(name, false, func(s OperationSpec) bool { return s.Verifiability == VerifiabilityVerifiable })
}
func IsUnverifiableMutation(name string) bool {
	return matchLookup(name, false, func(s OperationSpec) bool { return s.Verifiability == VerifiabilityUnverifiable })
}
func IsNonE071Operation(name string) bool {
	return matchLookup(name, false, func(s OperationSpec) bool { return s.CTSPolicy == CTSNonE071Buffer })
}
func IsBatchMutation(name string) bool {
	return matchLookup(name, true, func(s OperationSpec) bool { return s.BatchAllowed })
}
func IsFastPathMutation(name string) bool {
	return matchLookup(name, true, func(s OperationSpec) bool { return s.FastPathVerified })
}
func IsDestructiveLifecycle(name string) bool {
	return matchLookup(name, true, func(s OperationSpec) bool { return s.DestructiveLifecycle })
}
func IsTransportHeaderOperation(name string) bool {
	return matchLookup(name, true, func(s OperationSpec) bool { return s.CTSPolicy == CTSE070Transport })
}
func UnverifiableMutationReason(name string) (string, bool) {
	if s, ok := defaultCatalog.Lookup(name); ok {
		return s.UnverifiableDiagnosticReason()
	}
	return "", false
}
func PreviewTool(name string) (string, bool) {
	if s, ok := defaultCatalog.Lookup(name); ok && s.PreviewTool != "" {
		return s.PreviewTool, true
	}
	return "", false
}
