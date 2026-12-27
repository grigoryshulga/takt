package spec

var (
	envsDEVOnly    = []Environment{EnvDEV}
	envsDevAndSand = []Environment{EnvDEV, EnvSAND}
	envsDEVAndTST  = []Environment{EnvDEV, EnvSAND, EnvTEST}
	envsNoPRD      = []Environment{EnvDEV, EnvDevData, EnvSAND, EnvTEST}
	envsSTMS       = []Environment{EnvDEV, EnvTEST, EnvPRD}
	envsAll        = []Environment{EnvDEV, EnvDevData, EnvSAND, EnvTEST, EnvPRD}

	sourceObjectTypes = []string{"CLASS", "INTERFACE", "REPORT", "INCLUDE", "FUNCTION"}
	ddicObjectTypes   = []string{"STRUCTURE", "DOMA", "DTEL", "TTYP", "TABL", "VIEW", "ENQU", "SHLP", "MSAG", "ENHO"}
	unitTestObjTypes  = []string{"CLASS", "REPORT", "FUNCTION_GROUP"}
	tadirObjectTypes  = []string{"CLAS", "INTF", "PROG", "INCL", "FUGR", "FUNC", "TABL", "STRU", "DTEL", "DOMA", "TTYP", "VIEW", "ENQU", "SHLP", "ENHO", "MSAG", "DDLS", "DEVC"}

	objClass     = []string{"CLASS"}
	objInterface = []string{"INTERFACE"}
	objClassIntf = []string{"CLASS", "INTERFACE"}
	objFunc      = []string{"FUNCTION"}
	objClassFunc = []string{"CLASS", "FUNCTION"}
	objFugr      = []string{"FUGR"}
	objTrkorr    = []string{"TRKORR"}
	objDevc      = []string{"DEVC"}
	objTabl      = []string{"TABL"}
	objStruct    = []string{"STRUCTURE"}
	objEnhsEnho  = []string{"ENHS", "ENHO"}

	surfSAPCatalog = []Surface{SurfaceSAPCatalog}
	surfMut        = []Surface{SurfaceSAPCatalog, SurfacePRStep}
	surfMCP        = []Surface{SurfaceMCPBuiltIn}
	surfMCPAndSAP  = []Surface{SurfaceMCPBuiltIn, SurfaceSAPCatalog}
	surfPass       = []Surface{SurfaceMCPPassthrough}
	surfCodeExec   = []Surface{SurfaceMCPCodeExec}
)

type specOpt func(*OperationSpec)

var (
	optFastPath    specOpt = func(s *OperationSpec) { s.FastPathVerified = true }
	optBatch       specOpt = func(s *OperationSpec) { s.BatchAllowed = true }
	optDestructive specOpt = func(s *OperationSpec) { s.PolicyCategory, s.DestructiveLifecycle = PolicyDestructive, true }
	optEager       specOpt = func(s *OperationSpec) { s.Eager = true }
	optDryRun      specOpt = func(s *OperationSpec) { s.SupportsDryRun = true }
	optTask        specOpt = func(s *OperationSpec) { s.TaskSupport = "optional" }
	optWritable    specOpt = func(s *OperationSpec) { s.MCPReadOnlyHint = false }
	optDEVOnly     specOpt = func(s *OperationSpec) { s.SupportedEnvs, s.PRDCapability = envsDEVOnly, CapNone }
	optSTMS        specOpt = func(s *OperationSpec) { s.SupportedEnvs, s.PRDCapability = envsSTMS, CapSTMSStatus }
	optSurfMCPSAP  specOpt = func(s *OperationSpec) { s.Surfaces = surfMCPAndSAP }
	optSandbox     specOpt = func(s *OperationSpec) {
		s.SandboxExecute, s.MCPReadOnlyHint, s.SupportedEnvs, s.PRDCapability = true, false, envsDevAndSand, CapNone
	}
)

func optPreview(tool string) specOpt     { return func(s *OperationSpec) { s.PreviewTool = tool } }
func optPolicy(p PolicyCategory) specOpt { return func(s *OperationSpec) { s.PolicyCategory = p } }
func optWritePolicy(p PolicyCategory) specOpt {
	return func(s *OperationSpec) { s.WritePolicyCategory = p }
}
func optCTS(p CTSPolicy) specOpt { return func(s *OperationSpec) { s.CTSPolicy = p } }
func optUnv(r string) specOpt {
	return func(s *OperationSpec) { s.Verifiability, s.UnverifiableReason = VerifiabilityUnverifiable, r }
}
func optEnvs(e []Environment) specOpt { return func(s *OperationSpec) { s.SupportedEnvs = e } }
func optCap(c PRDCapability) specOpt  { return func(s *OperationSpec) { s.PRDCapability = c } }

func buildSpec(base OperationSpec, opts ...specOpt) OperationSpec {
	for _, fn := range opts {
		fn(&base)
	}
	return base
}

func mutSpec(name string, obj []string, opts ...specOpt) OperationSpec {
	return buildSpec(OperationSpec{Name: name, Kind: KindSAPMutation, Surfaces: surfMut, PolicyCategory: PolicyWrite, CTSPolicy: CTSLocalTmpAllowed, Verifiability: VerifiabilityVerifiable, MutatesSAP: true, ObjectTypes: obj, SupportedEnvs: envsDEVOnly}, opts...)
}
func lifeSpec(name string, obj []string, opts ...specOpt) OperationSpec {
	s := mutSpec(name, obj, opts...)
	s.LifecycleAction = true
	return s
}
func mcpSpec(name string, obj []string, opts ...specOpt) OperationSpec {
	return buildSpec(OperationSpec{Name: name, Kind: KindMCPTool, Surfaces: surfMCP, PolicyCategory: PolicyRead, CTSPolicy: CTSNone, Verifiability: VerifiabilityNotApplicable, MCPReadOnlyHint: true, HasOutputSchema: true, ObjectTypes: obj, SupportedEnvs: envsAll, PRDCapability: CapReadSource}, opts...)
}
func passSpec(name, upstream string, obj []string, opts ...specOpt) OperationSpec {
	return buildSpec(OperationSpec{Name: name, Kind: KindMCPPassthrough, Surfaces: surfPass, PolicyCategory: PolicyRead, CTSPolicy: CTSNone, Verifiability: VerifiabilityNotApplicable, MCPReadOnlyHint: true, HasOutputSchema: true, UpstreamName: upstream, ObjectTypes: obj, SupportedEnvs: envsAll, PRDCapability: CapReadSource}, opts...)
}
func sapReadSpec(name string, obj []string, opts ...specOpt) OperationSpec {
	return buildSpec(OperationSpec{Name: name, Kind: KindSAPRead, Surfaces: surfSAPCatalog, PolicyCategory: PolicyRead, CTSPolicy: CTSNone, Verifiability: VerifiabilityNotApplicable, ObjectTypes: obj, SupportedEnvs: envsAll, PRDCapability: CapReadSource}, opts...)
}

var defaultCatalog = func() *Catalog {
	entries := []OperationSpec{
		// 1. Core SAP Mutations
		mutSpec("sap_write_source", sourceObjectTypes, optPreview("sap_preview_write"), optFastPath, optBatch),
		mutSpec("sap_write_ddic", ddicObjectTypes, optPreview("sap_preview_ddic"), optFastPath, optBatch),
		mutSpec("sap_write_class_blocks", objClass, optPreview("sap_preview_class_blocks"), optCTS(CTSE071Required), optUnv("partial_class_blocks_write_not_verifiable"), optFastPath, optBatch),
		mutSpec("sap_create_transport", objTrkorr, optPolicy(PolicyCTS), optCTS(CTSE070Transport), optBatch),
		mutSpec("sap_create_transport_task", objTrkorr, optPolicy(PolicyCTS), optCTS(CTSE070Transport), optBatch),
		mutSpec("sap_update_transport_description", objTrkorr, optPolicy(PolicyCTS), optCTS(CTSE070Transport)),
		mutSpec("sap_create_package", objDevc, optPolicy(PolicyCTS), optCTS(CTSE071Required), optBatch),
		mutSpec("sap_record_object", sourceObjectTypes, optPolicy(PolicyCTS), optCTS(CTSE071Required), optUnv("transport_record_mutation_not_verifiable"), optBatch),
		mutSpec("sap_activate", sourceObjectTypes, optUnv("activation_mutation_not_verifiable"), optBatch),
		mutSpec("sap_revert_source", objFunc, optUnv("revert_source_mutation_not_verifiable")),

		// 2. Lifecycle SAP Mutations
		lifeSpec("sap_write_class_texts", objClassIntf, optCTS(CTSE071Required), optUnv("class_texts_write_not_verifiable"), optFastPath, optBatch),
		lifeSpec("sap_create_class_component", objClass, optCTS(CTSE071Required), optFastPath, optBatch),
		lifeSpec("sap_create_interface_component", objInterface, optCTS(CTSE071Required), optFastPath, optBatch),
		lifeSpec("sap_move_method_visibility", objClass, optCTS(CTSE071Required), optFastPath, optBatch),
		lifeSpec("sap_write_class_part", objClass, optCTS(CTSE071Required), optFastPath, optBatch),
		lifeSpec("sap_create_function_group", objFugr, optFastPath, optBatch),
		lifeSpec("sap_create_function_module", objFunc, optFastPath, optBatch),
		lifeSpec("sap_delete_editor_buffer", objFunc, optPolicy(PolicyDestructive), optCTS(CTSNonE071Buffer), optUnv("delete_editor_buffer_not_verifiable"), optFastPath),
		lifeSpec("sap_patch_structure", objStruct, optPreview("sap_preview_structure_patch"), optFastPath, optBatch),
		lifeSpec("sap_move_object_package", tadirObjectTypes, optBatch),
		lifeSpec("sap_install_bridge", objFugr, optCTS(CTSE071Required), optUnv("install_bridge_mutation_not_verifiable")),
		lifeSpec("sap_delete_class_component", objClass, optDestructive, optCTS(CTSE071Required)),
		lifeSpec("sap_delete_ddic", ddicObjectTypes, optDestructive),
		lifeSpec("sap_delete_object", []string{"CLASS", "REPORT", "INCLUDE"}, optDestructive),

		// 3. Legacy PR Step Mutation
		{Name: "sap_write_class_method", Kind: KindLegacyPRStep, Surfaces: []Surface{SurfacePRStep}, PolicyCategory: PolicyRead, CTSPolicy: CTSE071Required, Verifiability: VerifiabilityUnverifiable, UnverifiableReason: "partial_class_method_write_not_verifiable", MutatesSAP: true, ObjectTypes: objClass, SupportedEnvs: envsDEVOnly},
	}

	// 4. SAP Preview Operations
	for _, p := range []struct {
		name string
		obj  []string
	}{{"sap_preview_write", sourceObjectTypes}, {"sap_preview_ddic", ddicObjectTypes}, {"sap_preview_class_blocks", objClass}, {"sap_preview_structure_patch", objStruct}} {
		entries = append(entries, OperationSpec{Name: p.name, Kind: KindSAPPreview, Surfaces: surfSAPCatalog, PolicyCategory: PolicyDryRun, CTSPolicy: CTSNone, Verifiability: VerifiabilityNotApplicable, ObjectTypes: p.obj, SupportedEnvs: envsAll, PRDCapability: CapReadSource})
	}

	// 5. Built-in Agent MCP Tools
	entries = append(entries,
		mcpSpec("sap_task_context", nil, optEager),
		mcpSpec("sap_bind_system", nil, optWritable),
		mcpSpec("sap_search", tadirObjectTypes),
		mcpSpec("sap_read_source", sourceObjectTypes, optSurfMCPSAP, optEager),
		mcpSpec("sap_checkout", sourceObjectTypes, optPolicy(PolicyLocal), optWritable, optDEVOnly),
		mcpSpec("sap_check", sourceObjectTypes),
		mcpSpec("sap_bind_transport", objTrkorr, optPolicy(PolicyLocal), optWritable, optDEVOnly),
		mcpSpec("sap_request_transport", objTrkorr, optPolicy(PolicyCTS), optWritable, optDEVOnly),
		mcpSpec("sap_transport_status", objTrkorr, optSTMS),
		mcpSpec("sap_request_approval", objClass, optPolicy(PolicyWrite), optWritable, optDEVOnly),
		mcpSpec("sap_review_status", nil), mcpSpec("sap_operations_catalog", nil), mcpSpec("sap_operation_read", nil),
		mcpSpec("sap_operation_propose", nil, optPolicy(PolicyWrite), optWritable, optDryRun, optDEVOnly),
		mcpSpec("sap_operation_status", nil),
		mcpSpec("sap_withdraw_proposal", nil, optWritable, optDEVOnly),
		mcpSpec("sap_run_unit_tests", unitTestObjTypes, optSurfMCPSAP, optTask, optEnvs(envsDEVAndTST)),
		mcpSpec("sap_table_definition", []string{"TABL", "STRUCTURE"}, optSurfMCPSAP),
		mcpSpec("sap_table_data", objTabl, optSurfMCPSAP, optCap(CapSE16Read)),
		mcpSpec("sap_where_used", tadirObjectTypes, optSurfMCPSAP, optTask),
		mcpSpec("sap_definition", sourceObjectTypes, optSurfMCPSAP),
		mcpSpec("sap_source_search", objDevc, optSurfMCPSAP, optTask, optEager),
		mcpSpec("sap_outline", sourceObjectTypes, optSurfMCPSAP),
		mcpSpec("sap_class_overview", objClassIntf, optSurfMCPSAP),
		mcpSpec("sap_format", nil, optWritePolicy(PolicyLocal), optWritable),
		mcpSpec("sap_read_message_class", []string{"MSAG"}, optSurfMCPSAP),
		mcpSpec("sap_context_pack", nil, optTask),
		mcpSpec("sap_ui_dismiss_publish_batch", nil, optWritable, optDEVOnly),
		mcpSpec("sap_search_transports", objTrkorr, optSTMS),
		mcpSpec("sap_inspect_transport", objTrkorr, optSTMS),
		mcpSpec("sap_atc_variants", nil),
		mcpSpec("sap_atc_check", tadirObjectTypes, optTask),
		mcpSpec("sap_change_package", tadirObjectTypes, optPolicy(PolicyWrite), optWritable, optDryRun, optDEVOnly),
		mcpSpec("sap_dataset_fetch", objTabl), mcpSpec("sap_dataset_query", nil), mcpSpec("sap_dataset_compose", nil),
		mcpSpec("sap_query_benchmark", objTabl, optEnvs(envsNoPRD)),
		mcpSpec("sap_ui_dataset_page", nil), mcpSpec("sap_ui_dataset_aggregate", nil), mcpSpec("sap_ui_dataset_export", nil),
		mcpSpec("sap_ui_benchmark_rerun", nil, optEnvs(envsNoPRD)),
		mcpSpec("sap_report_bug", nil),
		mcpSpec("sap_pr_commit", nil, optWritable, optDryRun, optDEVOnly),
		mcpSpec("sap_pr_update", nil, optWritable, optDEVOnly),
		mcpSpec("sap_pr_status", nil, optEager),

		// 6. Whitelisted Passthrough MCP Tools
		passSpec("sap_list_dumps", "list_dumps", nil, optTask, optCap(CapST22Dumps)),
		passSpec("sap_read_dump", "read_dump", nil, optTask, optCap(CapST22Dumps)),
		passSpec("sap_system_info", "system_info", nil, optCap(CapSTMSStatus)),
		passSpec("sap_search_enhancements", "search_enhancements", objEnhsEnho),
		passSpec("sap_read_enhancement_spot", "read_enhancement_spot", []string{"ENHS"}),
		passSpec("sap_read_enhancement_implementation", "read_enhancement_implementation", []string{"ENHO"}),
		passSpec("sap_get_object_enhancements", "get_object_enhancements", objEnhsEnho),
		passSpec("sap_read_change_documents", "read_change_documents", nil, optTask),
		passSpec("sap_read_long_text", "read_long_text", nil), passSpec("sap_search_long_texts", "search_long_texts", nil),
		passSpec("sap_read_role", "read_role", nil), passSpec("sap_search_roles", "search_roles", nil), passSpec("sap_list_user_roles", "list_user_roles", nil),
		passSpec("sap_transport_import_history", "transport_import_history", objTrkorr, optTask, optSTMS),
		passSpec("sap_get_object_versions", "get_object_versions", sourceObjectTypes),
		passSpec("sap_get_object_diff", "get_object_diff", sourceObjectTypes),
		passSpec("sap_get_rfc_interface", "get_rfc_interface", objFunc),
		passSpec("sap_get_method_interface", "get_method_interface", objClassIntf),
		passSpec("sap_execute_function_module", "execute_function_module", objFunc, optSandbox, optTask),
		passSpec("sap_call_abap", "call_abap", objClassFunc, optSandbox, optTask),

		// 7. Phase 1A ABAP Code Execution MCP Tools
		buildSpec(OperationSpec{Name: "sap_code_execute", Kind: KindCodeExec, Surfaces: surfCodeExec, PolicyCategory: PolicyRead, CTSPolicy: CTSNone, Verifiability: VerifiabilityNotApplicable, CodeExec: true, ObjectTypes: objClassFunc, SupportedEnvs: envsDevAndSand}, optDryRun),
		OperationSpec{Name: "sap_ui_confirm_code_execute", Kind: KindCodeExec, Surfaces: surfCodeExec, PolicyCategory: PolicyRead, CTSPolicy: CTSNone, Verifiability: VerifiabilityNotApplicable, CodeExec: true, SupportedEnvs: envsDevAndSand},
		OperationSpec{Name: "sap_ui_dismiss_code_execute", Kind: KindCodeExec, Surfaces: surfCodeExec, PolicyCategory: PolicyRead, CTSPolicy: CTSNone, Verifiability: VerifiabilityNotApplicable, CodeExec: true, SupportedEnvs: envsDevAndSand},

		// 8. SAP Backend Read-Only Operations
		sapReadSpec("sap_connection_info", nil, optCap(CapSTMSStatus)),
		sapReadSpec("sap_list_transports", objTrkorr, optSTMS),
		sapReadSpec("sap_get_transport", objTrkorr, optSTMS),
		sapReadSpec("sap_workbench_tasks", objTrkorr, optSTMS),
		sapReadSpec("sap_search_classes", objClass), sapReadSpec("sap_search_objects", tadirObjectTypes),
		sapReadSpec("sap_repository_children", []string{"DEVC", "FUGR"}), sapReadSpec("sap_read_editor_buffer", objFunc),
		sapReadSpec("sap_list_object_history", sourceObjectTypes), sapReadSpec("sap_read_history_source", sourceObjectTypes),
		sapReadSpec("sap_object_status", tadirObjectTypes), sapReadSpec("sap_check_source", sourceObjectTypes),
		sapReadSpec("sap_bridge_status", nil, optCap(CapSTMSStatus)), sapReadSpec("sap_read_ddic", ddicObjectTypes),
		sapReadSpec("sap_read_class_part", objClass), sapReadSpec("sap_read_package", objDevc),
		sapReadSpec("sap_read_function_group", objFugr), sapReadSpec("sap_check_new_fm_request", []string{"FUGR", "FUNCTION"}),
	)
	return newCatalog(entries)
}()
