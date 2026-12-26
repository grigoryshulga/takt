package spec

import (
	"slices"
	"testing"
)

func TestRegistryInvariants(t *testing.T) {
	t.Parallel()

	reg := Registry()
	if reg == nil || reg.Len() == 0 {
		t.Fatal("Registry() must return a non-empty catalog")
	}

	all := All()
	if len(all) != reg.Len() {
		t.Fatalf("All() len = %d, want %d", len(all), reg.Len())
	}

	seen := make(map[string]struct{}, len(all))
	for _, s := range all {
		if s.Name == "" {
			t.Fatal("catalog contains empty operation name")
		}
		if _, dup := seen[s.Name]; dup {
			t.Fatalf("duplicate operation name %q", s.Name)
		}
		seen[s.Name] = struct{}{}

		if !s.Kind.IsValid() {
			t.Errorf("%s: invalid Kind %q", s.Name, s.Kind)
		}
		if len(s.Surfaces) == 0 {
			t.Errorf("%s: Surfaces must be non-empty", s.Name)
		}
		for _, surf := range s.Surfaces {
			if !surf.IsValid() {
				t.Errorf("%s: invalid Surface %q", s.Name, surf)
			}
		}
		if !s.PolicyCategory.IsValid() {
			t.Errorf("%s: invalid PolicyCategory %q", s.Name, s.PolicyCategory)
		}
		if s.WritePolicyCategory != "" && !s.WritePolicyCategory.IsValid() {
			t.Errorf("%s: invalid WritePolicyCategory %q", s.Name, s.WritePolicyCategory)
		}
		if !s.CTSPolicy.IsValid() {
			t.Errorf("%s: invalid CTSPolicy %q", s.Name, s.CTSPolicy)
		}
		if !s.Verifiability.IsValid() {
			t.Errorf("%s: invalid Verifiability %q", s.Name, s.Verifiability)
		}
		if !s.PRDCapability.IsValid() {
			t.Errorf("%s: invalid PRDCapability %q", s.Name, s.PRDCapability)
		}
		if len(s.SupportedEnvs) == 0 {
			t.Errorf("%s: SupportedEnvs must be non-empty", s.Name)
		}
		for _, env := range s.SupportedEnvs {
			if !env.IsValid() {
				t.Errorf("%s: invalid Environment %q", s.Name, env)
			}
		}

		if s.MutatesSAP {
			if s.CTSPolicy == CTSNone {
				t.Errorf("%s: SAP mutation must declare a non-none CTSPolicy", s.Name)
			}
			if s.Verifiability == VerifiabilityNotApplicable {
				t.Errorf("%s: SAP mutation must declare VerifiabilityVerifiable or VerifiabilityUnverifiable", s.Name)
			}
			if !slices.Equal(s.SupportedEnvs, []Environment{EnvDEV}) {
				t.Errorf("%s: SAP mutation must be DEV-only, got %v", s.Name, s.SupportedEnvs)
			}
		} else {
			if s.CTSPolicy != CTSNone {
				t.Errorf("%s: non-SAP-mutating operation must have CTSNone, got %q", s.Name, s.CTSPolicy)
			}
			if s.Verifiability != VerifiabilityNotApplicable {
				t.Errorf("%s: non-SAP-mutating operation must have VerifiabilityNotApplicable, got %q", s.Name, s.Verifiability)
			}
		}

		if s.Verifiability == VerifiabilityUnverifiable {
			if s.UnverifiableReason == "" {
				t.Errorf("%s: VerifiabilityUnverifiable requires non-empty UnverifiableReason", s.Name)
			}
			if reason, ok := s.UnverifiableDiagnosticReason(); !ok || reason == "" {
				t.Errorf("%s: UnverifiableDiagnosticReason() failed", s.Name)
			}
		} else {
			if s.UnverifiableReason != "" {
				t.Errorf("%s: non-unverifiable op must not set UnverifiableReason (%q)", s.Name, s.UnverifiableReason)
			}
			if reason, ok := s.UnverifiableDiagnosticReason(); ok || reason != "" {
				t.Errorf("%s: UnverifiableDiagnosticReason() = (%q, %v), want (\"\", false)", s.Name, reason, ok)
			}
		}

		if s.PreviewTool != "" {
			prev, ok := Lookup(s.PreviewTool)
			if !ok {
				t.Errorf("%s: PreviewTool %q not found in catalog", s.Name, s.PreviewTool)
			} else if prev.PolicyCategory != PolicyDryRun || prev.Kind != KindSAPPreview {
				t.Errorf("%s: PreviewTool %q must have Kind=sap_preview and PolicyCategory=dryRun, got (%q, %q)", s.Name, s.PreviewTool, prev.Kind, prev.PolicyCategory)
			}
		}

		if s.DestructiveLifecycle && !s.LifecycleAction {
			t.Errorf("%s: DestructiveLifecycle requires LifecycleAction=true", s.Name)
		}
		if s.BatchAllowed {
			if !s.MutatesSAP || !s.HasSurface(SurfaceSAPCatalog) {
				t.Errorf("%s: BatchAllowed requires MutatesSAP=true and SurfaceSAPCatalog", s.Name)
			}
			if s.DestructiveLifecycle {
				t.Errorf("%s: destructive lifecycle mutation must not be BatchAllowed", s.Name)
			}
		}
	}
}

func TestLookupNormalization(t *testing.T) {
	t.Parallel()

	s1, ok := Lookup("sap_write_source")
	if !ok {
		t.Fatal("expected sap_write_source to exist")
	}
	s2, ok := Lookup("  SAP_WRITE_SOURCE \t")
	if !ok {
		t.Fatal("expected case/whitespace-insensitive Lookup to succeed")
	}
	if s1.Name != s2.Name || s1.PreviewTool != s2.PreviewTool {
		t.Fatalf("normalized Lookup mismatch: %+v vs %+v", s1, s2)
	}
	if _, ok := Lookup("sap_nonexistent_operation_xyz"); ok {
		t.Fatal("expected unknown operation to return ok=false")
	}
	if _, ok := Lookup("   "); ok {
		t.Fatal("expected blank name to return ok=false")
	}
}

func TestRegistryImmutability(t *testing.T) {
	t.Parallel()

	// Mutating slices returned by Lookup must not affect subsequent reads.
	orig, ok := Lookup("sap_write_source")
	if !ok {
		t.Fatal("expected sap_write_source")
	}
	origSurfaces := slices.Clone(orig.Surfaces)
	origTypes := slices.Clone(orig.ObjectTypes)
	origEnvs := slices.Clone(orig.SupportedEnvs)

	orig.Surfaces[0] = Surface("corrupted")
	orig.ObjectTypes[0] = "CORRUPTED"
	orig.SupportedEnvs[0] = Environment("CORRUPTED")
	orig.PreviewTool = "corrupted"

	fresh, ok := Lookup("sap_write_source")
	if !ok {
		t.Fatal("expected sap_write_source")
	}
	if !slices.Equal(fresh.Surfaces, origSurfaces) {
		t.Fatalf("Surfaces mutated through Lookup: got %v, want %v", fresh.Surfaces, origSurfaces)
	}
	if !slices.Equal(fresh.ObjectTypes, origTypes) {
		t.Fatalf("ObjectTypes mutated through Lookup: got %v, want %v", fresh.ObjectTypes, origTypes)
	}
	if !slices.Equal(fresh.SupportedEnvs, origEnvs) {
		t.Fatalf("SupportedEnvs mutated through Lookup: got %v, want %v", fresh.SupportedEnvs, origEnvs)
	}
	if fresh.PreviewTool != "sap_preview_write" {
		t.Fatalf("PreviewTool mutated: got %q", fresh.PreviewTool)
	}

	// Mutating slices returned by All/Mutations/ReadOnly/Unverifiable must not affect Registry.
	all := All()
	firstName := all[0].Name
	all[0].Name = "mutated_name"
	all[0].SupportedEnvs[0] = Environment("MUTATED")

	allAgain := All()
	if allAgain[0].Name != firstName {
		t.Fatalf("All() slice element mutated: got %q, want %q", allAgain[0].Name, firstName)
	}
	if allAgain[0].SupportedEnvs[0] == Environment("MUTATED") {
		t.Fatal("All() nested SupportedEnvs slice was mutated")
	}

	muts := Mutations()
	if len(muts) == 0 {
		t.Fatal("Mutations() must be non-empty")
	}
	muts[0].Surfaces[0] = Surface("mutated")
	if Mutations()[0].Surfaces[0] == Surface("mutated") {
		t.Fatal("Mutations() nested Surfaces slice was mutated")
	}

	ro := ReadOnly()
	if len(ro) == 0 {
		t.Fatal("ReadOnly() must be non-empty")
	}
	ro[0].SupportedEnvs[0] = Environment("mutated")
	if ReadOnly()[0].SupportedEnvs[0] == Environment("mutated") {
		t.Fatal("ReadOnly() nested SupportedEnvs slice was mutated")
	}

	unv := Unverifiable()
	if len(unv) == 0 {
		t.Fatal("Unverifiable() must be non-empty")
	}
	unv[0].ObjectTypes[0] = "MUTATED"
	if Unverifiable()[0].ObjectTypes[0] == "MUTATED" {
		t.Fatal("Unverifiable() nested ObjectTypes slice was mutated")
	}
}

func TestHelpers(t *testing.T) {
	t.Parallel()

	// Verifiability helpers (ready for W3-07b sappr/operation_verifiability.go).
	unvNames := UnverifiableMutations()
	if len(unvNames) == 0 || !slices.IsSorted(unvNames) {
		t.Fatalf("UnverifiableMutations() must be non-empty and sorted, got %v", unvNames)
	}
	for _, name := range unvNames {
		if !IsUnverifiableMutation(name) {
			t.Errorf("IsUnverifiableMutation(%q) = false, want true", name)
		}
		if IsVerifiable(name) {
			t.Errorf("IsVerifiable(%q) = true, want false", name)
		}
		if reason, ok := UnverifiableMutationReason("  " + name + " "); !ok || reason == "" {
			t.Errorf("UnverifiableMutationReason(%q) = (%q, %v), want non-empty true", name, reason, ok)
		}
	}
	if !IsVerifiable("sap_write_source") || IsUnverifiableMutation("sap_write_source") {
		t.Fatal("sap_write_source must be verifiable and not unverifiable")
	}
	if IsVerifiable("sap_read_source") || IsUnverifiableMutation("sap_read_source") {
		t.Fatal("sap_read_source must be neither verifiable nor unverifiable (not_applicable)")
	}
	if IsVerifiable("sap_unknown_op") || IsUnverifiableMutation("sap_unknown_op") {
		t.Fatal("unknown op must be neither verifiable nor unverifiable")
	}
	if reason, ok := UnverifiableMutationReason("sap_write_source"); ok || reason != "" {
		t.Fatalf("UnverifiableMutationReason(sap_write_source) = (%q, %v), want (\"\", false)", reason, ok)
	}

	// CTS / Non-E071 / Transport header helpers.
	if !IsNonE071Operation("sap_delete_editor_buffer") || !IsNonE071Operation(" SAP_DELETE_EDITOR_BUFFER ") {
		t.Fatal("sap_delete_editor_buffer must be recognized as non-E071")
	}
	if IsNonE071Operation("sap_write_source") {
		t.Fatal("sap_write_source must not be non-E071")
	}
	for _, trOp := range []string{"sap_create_transport", "sap_create_transport_task", "sap_update_transport_description"} {
		if !IsTransportHeaderOperation(trOp) {
			t.Errorf("IsTransportHeaderOperation(%q) = false, want true", trOp)
		}
	}
	if IsTransportHeaderOperation("sap_create_package") {
		t.Fatal("sap_create_package is not a transport header operation")
	}

	// PreviewTool / Batch / FastPath / Destructive / Sandbox helpers.
	if prev, ok := PreviewTool("sap_write_source"); !ok || prev != "sap_preview_write" {
		t.Fatalf("PreviewTool(sap_write_source) = (%q, %v), want (sap_preview_write, true)", prev, ok)
	}
	if prev, ok := PreviewTool("sap_activate"); ok || prev != "" {
		t.Fatalf("PreviewTool(sap_activate) = (%q, %v), want (\"\", false)", prev, ok)
	}
	if !IsBatchMutation("sap_write_source") || IsBatchMutation("sap_delete_object") || IsBatchMutation("sap_update_transport_description") {
		t.Fatal("unexpected IsBatchMutation classification")
	}
	if got := len(Registry().BatchMutations()); got != 17 {
		t.Fatalf("BatchMutations() len = %d, want 17", got)
	}
	if !IsFastPathMutation("sap_write_source") || IsFastPathMutation("sap_create_transport") {
		t.Fatal("unexpected IsFastPathMutation classification")
	}
	if !IsDestructiveLifecycle("sap_delete_object") || IsDestructiveLifecycle("sap_delete_editor_buffer") {
		t.Fatal("unexpected IsDestructiveLifecycle classification")
	}
	if sb := Registry().SandboxExecute(); len(sb) != 2 {
		t.Fatalf("SandboxExecute() len = %d, want 2", len(sb))
	}
}
