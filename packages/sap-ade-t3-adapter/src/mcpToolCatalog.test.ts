import type { SapAdeAgentToolDefinition } from "@sap-ade/core";
import { SAP_ADE_MCP_TOOLS_CONTRACT } from "@sap-ade/core/mcp-tools-contract";
import { describe, expect, it } from "@effect/vitest";

import {
  DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
  SAP_ADE_AGENT_TOOLS,
  SAP_ADE_FORBIDDEN_AGENT_TOOLS,
  SAP_ADE_MCP_ROLE_PROFILES,
  SAP_ADE_MCP_ROLE_PROFILE_TOOLS,
  SAP_ADE_PASSTHROUGH_TOOLS,
  SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS,
  filterSapAdeAgentTools,
  filterSapAdeAgentToolsForCatalog,
  isSapAdeForbiddenAgentTool,
  isSapAdeToolAllowedInCatalog,
  isSapAdeToolAllowedInProfile,
  parseSapAdeMcpRoleProfile,
  resolveSapAdeMcpRoleProfile,
} from "./mcpToolCatalog.ts";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const assertRequiredMatchesProperties = (schema: unknown, path: string): void => {
  if (!isRecord(schema)) return;
  if (Array.isArray(schema.required)) {
    const properties = isRecord(schema.properties) ? schema.properties : {};
    for (const field of schema.required) {
      expect(
        typeof field === "string" && Object.hasOwn(properties, field),
        `${path} requires "${String(field)}" but has no such property`,
      ).toBe(true);
    }
  }
  if (isRecord(schema.properties)) {
    for (const [key, value] of Object.entries(schema.properties)) {
      assertRequiredMatchesProperties(value, `${path}.properties.${key}`);
    }
  }
  if (isRecord(schema.items)) assertRequiredMatchesProperties(schema.items, `${path}.items`);
  for (const keyword of ["anyOf", "oneOf", "allOf"]) {
    const branches = schema[keyword];
    if (!Array.isArray(branches)) continue;
    branches.forEach((branch, index) =>
      assertRequiredMatchesProperties(branch, `${path}.${keyword}[${index}]`),
    );
  }
};

describe("SAP ADE fallback MCP tool catalog", () => {
  it("lists the 45 SSOT non-passthrough tools with unique names, object inputSchemas, and wrapped outputSchemas", () => {
    expect(SAP_ADE_AGENT_TOOLS).toHaveLength(45);
    expect(new Set(SAP_ADE_AGENT_TOOLS.map((tool) => tool.name)).size).toBe(45);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_bind_system")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_dataset_compose")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_report_bug")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "state_get")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "state_cas")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "state_history")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_ui_context_read")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_code_execute")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_ui_confirm_code_execute")).toBe(
      true,
    );
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_ui_dismiss_code_execute")).toBe(
      true,
    );
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_read_message_class")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_context_pack")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_search_transports")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_inspect_transport")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_atc_variants")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_atc_check")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_change_package")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_dataset_fetch")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_dataset_query")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_query_benchmark")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_ui_dataset_page")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_ui_dataset_aggregate")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_ui_dataset_export")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_ui_benchmark_rerun")).toBe(true);
    for (const tool of SAP_ADE_AGENT_TOOLS) {
      expect(tool.inputSchema, tool.name).toMatchObject({
        type: "object",
        additionalProperties: false,
      });
      expect(tool.outputSchema, tool.name).toMatchObject({
        type: "object",
        oneOf: [
          expect.objectContaining({ type: "object" }),
          expect.objectContaining({
            type: "object",
            properties: expect.objectContaining({
              spilled: { type: "boolean", const: true },
            }),
          }),
          expect.objectContaining({
            type: "object",
            properties: expect.objectContaining({
              structuredContentTruncated: { type: "boolean", const: true },
            }),
          }),
        ],
      });
    }
  });

  it("never requires a field that the same object does not define", () => {
    for (const tool of SAP_ADE_AGENT_TOOLS) {
      assertRequiredMatchesProperties(tool.inputSchema, tool.name);
      assertRequiredMatchesProperties(tool.outputSchema, `${tool.name}.outputSchema`);
    }
  });

  it("removes legacy publish/proposal aliases and forbids them in every role profile", () => {
    const removedTools = [
      "sap_propose_publish_batch",
      "sap_propose_local_changes",
      "sap_request_approval",
      "sap_operation_propose",
      "sap_withdraw_proposal",
      "sap_request_transport",
      "sap_ui_confirm_publish_batch",
      "sap_ui_dismiss_publish_batch",
      "sap_operation_status",
      "sap_review_status",
      "sap_pr_reply",
      "sap_pr_close",
    ] as const;
    for (const name of removedTools) {
      expect(
        SAP_ADE_AGENT_TOOLS.some((entry) => entry.name === name),
        name,
      ).toBe(false);
      for (const profile of SAP_ADE_MCP_ROLE_PROFILES) {
        expect(isSapAdeToolAllowedInProfile(name, profile), `${name} in ${profile}`).toBe(false);
        expect(
          isSapAdeToolAllowedInCatalog(name, SAP_ADE_AGENT_TOOLS, profile),
          `${name} catalog ${profile}`,
        ).toBe(false);
      }
    }
  });

  it("exposes DEV/TEST/PRD targetEnv on read tools and schemas/profiles for v1.1.0 CTS and ATC tools", () => {
    const byName = new Map(SAP_ADE_AGENT_TOOLS.map((entry) => [entry.name, entry]));
    const targetEnvTools = [
      "sap_search",
      "sap_read_source",
      "sap_transport_status",
      "sap_operation_read",
      "sap_table_definition",
      "sap_table_data",
      "sap_where_used",
      "sap_definition",
      "sap_source_search",
      "sap_outline",
      "sap_class_overview",
      "sap_read_message_class",
      "sap_context_pack",
      "sap_search_transports",
      "sap_inspect_transport",
      "sap_atc_variants",
      "sap_atc_check",
    ];
    for (const name of targetEnvTools) {
      const entry = byName.get(name);
      expect(entry, `missing tool ${name}`).toBeDefined();
      const props = (entry?.inputSchema as { properties?: Record<string, unknown> } | undefined)
        ?.properties;
      expect(props?.targetEnv, `${name} missing targetEnv`).toMatchObject({
        type: "string",
        pattern: expect.stringContaining("DEV_DATA"),
      });
    }

    for (const name of [
      "sap_search_transports",
      "sap_inspect_transport",
      "sap_atc_variants",
      "sap_atc_check",
    ]) {
      const entry = byName.get(name);
      expect(entry?.annotations).toEqual({ readOnlyHint: true, destructiveHint: false });
      for (const profile of SAP_ADE_MCP_ROLE_PROFILES) {
        expect(isSapAdeToolAllowedInProfile(name, profile), `${name} in ${profile}`).toBe(true);
      }
    }

    const inspectTool = byName.get("sap_inspect_transport");
    expect((inspectTool?.inputSchema as { required?: string[] } | undefined)?.required).toEqual([
      "trkorr",
    ]);

    const changePackageTool = byName.get("sap_change_package");
    expect(changePackageTool).toBeDefined();
    expect(changePackageTool?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
    });
    expect(
      (changePackageTool?.inputSchema as { required?: string[] } | undefined)?.required,
    ).toEqual(["objectType", "objectName", "targetPackage"]);
    expect(isSapAdeToolAllowedInProfile("sap_change_package", "full")).toBe(true);
    expect(isSapAdeToolAllowedInProfile("sap_change_package", "cts-ops")).toBe(true);
    expect(isSapAdeToolAllowedInProfile("sap_change_package", "read-only")).toBe(false);
    expect(isSapAdeToolAllowedInProfile("sap_change_package", "abap-author")).toBe(false);
  });

  it("exposes v1.2.1 data explorer and benchmark tools with _meta.ui, readOnlyHint, and profiles", () => {
    const byName = new Map(SAP_ADE_AGENT_TOOLS.map((entry) => [entry.name, entry]));
    const dataTools = [
      {
        name: "sap_dataset_fetch",
        meta: { ui: { resourceUri: "ui://sap-ade/data-explorer", visibility: ["model", "app"] } },
        requiredInput: ["table"],
      },
      {
        name: "sap_dataset_query",
        meta: { ui: { resourceUri: "ui://sap-ade/data-explorer", visibility: ["model", "app"] } },
        requiredInput: ["sql"],
      },
      {
        name: "sap_query_benchmark",
        meta: { ui: { resourceUri: "ui://sap-ade/benchmark", visibility: ["model", "app"] } },
        requiredInput: ["table", "variants"],
      },
      {
        name: "sap_ui_dataset_page",
        meta: { ui: { visibility: ["app"] } },
        title: "Страница локального датасета SAP",
        requiredInput: ["datasetId"],
      },
      {
        name: "sap_ui_dataset_aggregate",
        meta: { ui: { visibility: ["app"] } },
        title: "Агрегация локального датасета SAP",
        requiredInput: ["datasetId", "metrics"],
      },
      {
        name: "sap_ui_dataset_export",
        meta: { ui: { visibility: ["app"] } },
        title: "Экспорт локального датасета SAP",
        requiredInput: ["datasetId", "format"],
      },
      {
        name: "sap_ui_benchmark_rerun",
        meta: { ui: { visibility: ["app"] } },
        title: "Перезапустить бенчмарк SAP",
        requiredInput: ["benchmarkId"],
      },
    ] as const;

    for (const spec of dataTools) {
      const entry = byName.get(spec.name);
      expect(entry, `missing tool ${spec.name}`).toBeDefined();
      expect(entry?.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        ...("title" in spec ? { title: spec.title } : {}),
      });
      expect(entry?._meta).toEqual(spec.meta);
      expect((entry?.inputSchema as { required?: string[] } | undefined)?.required).toEqual(
        spec.requiredInput,
      );
      expect(isSapAdeToolAllowedInProfile(spec.name, "full")).toBe(true);
      expect(isSapAdeToolAllowedInProfile(spec.name, "read-only")).toBe(true);
      expect(isSapAdeToolAllowedInProfile(spec.name, "abap-author")).toBe(true);
      expect(isSapAdeToolAllowedInProfile(spec.name, "cts-ops")).toBe(false);
    }
  });

  it("filters tools by role profile and preserves full catalog by default", () => {
    expect(DEFAULT_SAP_ADE_MCP_ROLE_PROFILE).toBe("full");
    expect(SAP_ADE_MCP_ROLE_PROFILES).toEqual(["full", "read-only", "abap-author", "cts-ops"]);

    expect(filterSapAdeAgentTools(SAP_ADE_AGENT_TOOLS)).toHaveLength(45);
    expect(filterSapAdeAgentTools(SAP_ADE_AGENT_TOOLS, "full")).toHaveLength(45);

    const readOnly = filterSapAdeAgentTools(SAP_ADE_AGENT_TOOLS, "read-only");
    expect(readOnly).toHaveLength(34);
    for (const tool of readOnly) {
      expect(
        (tool.annotations as { readonly readOnlyHint?: boolean } | undefined)?.readOnlyHint,
      ).toBe(true);
    }
    expect(isSapAdeToolAllowedInProfile("sap_read_source", "read-only")).toBe(true);
    expect(isSapAdeToolAllowedInProfile("sap_read_message_class", "read-only")).toBe(true);
    expect(isSapAdeToolAllowedInProfile("sap_context_pack", "read-only")).toBe(true);
    expect(isSapAdeToolAllowedInProfile("sap_checkout", "read-only")).toBe(false);
    expect(isSapAdeToolAllowedInProfile("sap_propose_local_changes", "read-only")).toBe(false);
    expect(isSapAdeToolAllowedInProfile("sap_change_package", "read-only")).toBe(false);

    const author = filterSapAdeAgentTools(SAP_ADE_AGENT_TOOLS, "abap-author");
    const authorNames = new Set(author.map((entry) => entry.name));
    expect(authorNames.has("sap_checkout")).toBe(true);
    expect(authorNames.has("sap_format")).toBe(true);
    expect(authorNames.has("sap_check")).toBe(true);
    expect(authorNames.has("sap_read_message_class")).toBe(true);
    expect(authorNames.has("sap_context_pack")).toBe(true);
    expect(authorNames.has("sap_pr_commit")).toBe(true);
    expect(authorNames.has("sap_pr_update")).toBe(true);
    expect(authorNames.has("sap_pr_status")).toBe(true);
    expect(authorNames.has("sap_bind_transport")).toBe(false);
    expect(authorNames.has("sap_request_transport")).toBe(false);
    expect(authorNames.has("sap_operation_propose")).toBe(false);
    expect(authorNames.has("sap_change_package")).toBe(false);

    const cts = filterSapAdeAgentTools(SAP_ADE_AGENT_TOOLS, "cts-ops");
    const ctsNames = new Set(cts.map((entry) => entry.name));
    expect(ctsNames.has("sap_bind_transport")).toBe(true);
    expect(ctsNames.has("sap_pr_status")).toBe(true);
    expect(ctsNames.has("sap_pr_commit")).toBe(false);
    expect(ctsNames.has("sap_pr_update")).toBe(false);
    expect(ctsNames.has("sap_operations_catalog")).toBe(true);
    expect(ctsNames.has("sap_change_package")).toBe(true);
    expect(ctsNames.has("sap_read_message_class")).toBe(false);
    expect(ctsNames.has("sap_context_pack")).toBe(false);
    expect(ctsNames.has("sap_checkout")).toBe(false);
    expect(ctsNames.has("sap_format")).toBe(false);

    // #92/#122: sap_bind_system is allowed ONLY in full and abap-author.
    expect(isSapAdeToolAllowedInProfile("sap_bind_system", "full")).toBe(true);
    expect(isSapAdeToolAllowedInProfile("sap_bind_system", "abap-author")).toBe(true);
    expect(isSapAdeToolAllowedInProfile("sap_bind_system", "read-only")).toBe(false);
    expect(isSapAdeToolAllowedInProfile("sap_bind_system", "cts-ops")).toBe(false);
    const dynamicBindTool: ReadonlyArray<SapAdeAgentToolDefinition> = [
      {
        name: "sap_bind_system",
        description: "Switch bound SAP profile",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, destructiveHint: false },
      },
    ];
    expect(
      filterSapAdeAgentToolsForCatalog(dynamicBindTool, "full").map((entry) => entry.name),
    ).toEqual(["sap_bind_system"]);
    expect(
      filterSapAdeAgentToolsForCatalog(dynamicBindTool, "abap-author").map((entry) => entry.name),
    ).toEqual(["sap_bind_system"]);
    expect(filterSapAdeAgentToolsForCatalog(dynamicBindTool, "read-only")).toEqual([]);
    expect(filterSapAdeAgentToolsForCatalog(dynamicBindTool, "cts-ops")).toEqual([]);
    expect(isSapAdeToolAllowedInCatalog("sap_bind_system", dynamicBindTool, "read-only")).toBe(
      false,
    );
    expect(isSapAdeToolAllowedInCatalog("sap_bind_system", dynamicBindTool, "cts-ops")).toBe(false);
    expect(isSapAdeToolAllowedInCatalog("sap_bind_system", dynamicBindTool, "abap-author")).toBe(
      true,
    );
    expect(isSapAdeToolAllowedInCatalog("sap_bind_system", dynamicBindTool, "full")).toBe(true);

    const union = new Set([
      ...SAP_ADE_MCP_ROLE_PROFILE_TOOLS["read-only"],
      ...SAP_ADE_MCP_ROLE_PROFILE_TOOLS["abap-author"],
      ...SAP_ADE_MCP_ROLE_PROFILE_TOOLS["cts-ops"],
    ]);
    expect([...union].sort()).toEqual(
      [...SAP_ADE_AGENT_TOOLS.map((entry) => entry.name), ...SAP_ADE_PASSTHROUGH_TOOLS].sort(),
    );
    expect([...SAP_ADE_MCP_ROLE_PROFILE_TOOLS.full].sort()).toEqual([...union].sort());
  });

  it("classifies the 20 dynamic passthrough tools across all four MCP role profiles", () => {
    expect(SAP_ADE_PASSTHROUGH_TOOLS).toHaveLength(20);
    expect(new Set(SAP_ADE_PASSTHROUGH_TOOLS).size).toBe(20);

    const passthroughDefinitions: ReadonlyArray<SapAdeAgentToolDefinition> = Object.entries(
      SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS,
    ).map(([name, annotations]) => ({
      name,
      description: `Dynamic passthrough tool ${name}`,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations,
    }));
    const fullDynamicCatalog = [...SAP_ADE_AGENT_TOOLS, ...passthroughDefinitions];

    // full: 45 static + 20 passthrough = 65
    expect(filterSapAdeAgentToolsForCatalog(fullDynamicCatalog, "full")).toHaveLength(65);

    // read-only: 34 static read-only + 18 passthrough read-only = 52 (no sap_call_abap / sap_execute_function_module / state_cas / code-exec / sap_bind_system)
    const readOnlyList = filterSapAdeAgentToolsForCatalog(fullDynamicCatalog, "read-only");
    expect(readOnlyList).toHaveLength(52);
    const readOnlyNames = new Set(readOnlyList.map((entry) => entry.name));
    expect(readOnlyNames.has("sap_list_dumps")).toBe(true);
    expect(readOnlyNames.has("sap_get_rfc_interface")).toBe(true);
    expect(readOnlyNames.has("sap_get_method_interface")).toBe(true);
    expect(readOnlyNames.has("state_get")).toBe(true);
    expect(readOnlyNames.has("state_history")).toBe(true);
    expect(readOnlyNames.has("sap_ui_context_read")).toBe(true);
    expect(readOnlyNames.has("state_cas")).toBe(false);
    expect(readOnlyNames.has("sap_code_execute")).toBe(false);
    expect(readOnlyNames.has("sap_ui_confirm_code_execute")).toBe(false);
    expect(readOnlyNames.has("sap_ui_dismiss_code_execute")).toBe(false);
    expect(readOnlyNames.has("sap_execute_function_module")).toBe(false);
    expect(readOnlyNames.has("sap_call_abap")).toBe(false);

    // abap-author: 40 static + 20 passthrough = 60
    const authorList = filterSapAdeAgentToolsForCatalog(fullDynamicCatalog, "abap-author");
    expect(authorList).toHaveLength(60);
    const authorNames = new Set(authorList.map((entry) => entry.name));
    for (const name of SAP_ADE_PASSTHROUGH_TOOLS) {
      expect(authorNames.has(name), `abap-author should include ${name}`).toBe(true);
    }

    // cts-ops: 18 static + 4 landscape/version passthrough = 22
    const ctsList = filterSapAdeAgentToolsForCatalog(fullDynamicCatalog, "cts-ops");
    expect(ctsList).toHaveLength(22);
    const ctsNames = new Set(ctsList.map((entry) => entry.name));
    for (const allowedCtsPassthrough of [
      "sap_system_info",
      "sap_transport_import_history",
      "sap_get_object_versions",
      "sap_get_object_diff",
    ]) {
      expect(ctsNames.has(allowedCtsPassthrough)).toBe(true);
    }
    expect(ctsNames.has("sap_list_dumps")).toBe(false);
    expect(ctsNames.has("sap_execute_function_module")).toBe(false);
    expect(ctsNames.has("sap_call_abap")).toBe(false);

    // Startup initialize.mcpTools only contains the 26 static baseline tools.
    // Passthrough tools allowed by the active profile must still pass isSapAdeToolAllowedInCatalog.
    expect(isSapAdeToolAllowedInCatalog("sap_list_dumps", SAP_ADE_AGENT_TOOLS, "full")).toBe(true);
    expect(isSapAdeToolAllowedInCatalog("sap_call_abap", SAP_ADE_AGENT_TOOLS, "full")).toBe(true);
    expect(isSapAdeToolAllowedInCatalog("sap_list_dumps", SAP_ADE_AGENT_TOOLS, "read-only")).toBe(
      true,
    );
    expect(
      isSapAdeToolAllowedInCatalog("sap_get_rfc_interface", SAP_ADE_AGENT_TOOLS, "read-only"),
    ).toBe(true);
    expect(isSapAdeToolAllowedInCatalog("sap_call_abap", SAP_ADE_AGENT_TOOLS, "read-only")).toBe(
      false,
    );
    expect(
      isSapAdeToolAllowedInCatalog("sap_execute_function_module", SAP_ADE_AGENT_TOOLS, "read-only"),
    ).toBe(false);
    expect(isSapAdeToolAllowedInCatalog("sap_list_dumps", SAP_ADE_AGENT_TOOLS, "abap-author")).toBe(
      true,
    );
    expect(isSapAdeToolAllowedInCatalog("sap_call_abap", SAP_ADE_AGENT_TOOLS, "abap-author")).toBe(
      true,
    );
    expect(
      isSapAdeToolAllowedInCatalog(
        "sap_execute_function_module",
        SAP_ADE_AGENT_TOOLS,
        "abap-author",
      ),
    ).toBe(true);
    expect(
      isSapAdeToolAllowedInCatalog("sap_transport_import_history", SAP_ADE_AGENT_TOOLS, "cts-ops"),
    ).toBe(true);
    expect(isSapAdeToolAllowedInCatalog("sap_system_info", SAP_ADE_AGENT_TOOLS, "cts-ops")).toBe(
      true,
    );
    expect(
      isSapAdeToolAllowedInCatalog("sap_get_object_versions", SAP_ADE_AGENT_TOOLS, "cts-ops"),
    ).toBe(true);
    expect(
      isSapAdeToolAllowedInCatalog("sap_get_object_diff", SAP_ADE_AGENT_TOOLS, "cts-ops"),
    ).toBe(true);
    expect(isSapAdeToolAllowedInCatalog("sap_list_dumps", SAP_ADE_AGENT_TOOLS, "cts-ops")).toBe(
      false,
    );
    expect(isSapAdeToolAllowedInCatalog("sap_call_abap", SAP_ADE_AGENT_TOOLS, "cts-ops")).toBe(
      false,
    );
    expect(
      isSapAdeToolAllowedInCatalog("sap_execute_function_module", SAP_ADE_AGENT_TOOLS, "cts-ops"),
    ).toBe(false);
  });

  it("parses and validates role profile names fail-closed", () => {
    expect(parseSapAdeMcpRoleProfile("read-only")).toBe("read-only");
    expect(parseSapAdeMcpRoleProfile("  ABAP-AUTHOR ")).toBe("abap-author");
    expect(parseSapAdeMcpRoleProfile("unknown")).toBeNull();
    expect(resolveSapAdeMcpRoleProfile(undefined)).toBe("full");
    expect(resolveSapAdeMcpRoleProfile("   ", "read-only")).toBe("read-only");
    expect(resolveSapAdeMcpRoleProfile("CTS-OPS")).toBe("cts-ops");
    expect(() => resolveSapAdeMcpRoleProfile("admin")).toThrow(
      /Unsupported SAP ADE MCP role profile/,
    );
  });

  it("filters and checks dynamic Go-provided tool catalogs by role profile", () => {
    const taskContextOutputSchema = {
      type: "object",
      properties: { bound: { type: "boolean" } },
      required: ["bound"],
    };
    const dynamicTools: ReadonlyArray<SapAdeAgentToolDefinition> = [
      {
        name: "sap_task_context",
        description: "Read task context",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        outputSchema: taskContextOutputSchema,
        annotations: { readOnlyHint: true, destructiveHint: false },
      },
      {
        name: "sap_checkout",
        description: "Checkout object",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        outputSchema: { type: "object", properties: { status: { type: "string" } } },
        annotations: { readOnlyHint: false, destructiveHint: false },
      },
      {
        name: "sap_bind_transport",
        description: "Bind transport",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        outputSchema: { type: "object", properties: { number: { type: "string" } } },
        annotations: { readOnlyHint: false, destructiveHint: false },
      },
      {
        name: "sap_go_dynamic_read",
        description: "New Go read-only tool",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        outputSchema: { type: "object", properties: { ok: { type: "boolean" } } },
        annotations: { readOnlyHint: true, destructiveHint: false },
      },
      {
        name: "sap_go_dynamic_write",
        description: "New Go mutating tool",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: false, destructiveHint: false },
      },
      {
        name: "sap_go_unannotated",
        description: "New Go tool without annotations",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
      },
    ];

    expect(filterSapAdeAgentToolsForCatalog(dynamicTools)).toEqual(dynamicTools);
    expect(filterSapAdeAgentToolsForCatalog(dynamicTools, "full")).toEqual(dynamicTools);

    const readOnlyDynamic = filterSapAdeAgentToolsForCatalog(dynamicTools, "read-only");
    expect(readOnlyDynamic.map((entry) => entry.name)).toEqual([
      "sap_task_context",
      "sap_go_dynamic_read",
    ]);
    expect(readOnlyDynamic[0]?.outputSchema).toEqual(taskContextOutputSchema);
    expect(readOnlyDynamic[1]?.outputSchema).toEqual({
      type: "object",
      properties: { ok: { type: "boolean" } },
    });

    const authorDynamic = filterSapAdeAgentToolsForCatalog(dynamicTools, "abap-author");
    expect(authorDynamic.map((entry) => entry.name)).toEqual(["sap_task_context", "sap_checkout"]);
    expect(authorDynamic[0]?.outputSchema).toEqual(taskContextOutputSchema);

    const ctsDynamic = filterSapAdeAgentToolsForCatalog(dynamicTools, "cts-ops");
    expect(ctsDynamic.map((entry) => entry.name)).toEqual([
      "sap_task_context",
      "sap_bind_transport",
    ]);
    expect(ctsDynamic[0]?.outputSchema).toEqual(taskContextOutputSchema);

    // full profile checks membership when catalog is non-empty
    expect(isSapAdeToolAllowedInCatalog("sap_go_dynamic_read", dynamicTools, "full")).toBe(true);
    expect(isSapAdeToolAllowedInCatalog("sap_go_dynamic_write", dynamicTools, "full")).toBe(true);
    expect(isSapAdeToolAllowedInCatalog("sap_nonexistent", dynamicTools, "full")).toBe(false);
    expect(isSapAdeToolAllowedInCatalog("sap_nonexistent", [], "full")).toBe(true);

    // read-only profile dynamically checks readOnlyHint on the catalog
    expect(isSapAdeToolAllowedInCatalog("sap_go_dynamic_read", dynamicTools, "read-only")).toBe(
      true,
    );
    expect(isSapAdeToolAllowedInCatalog("sap_go_dynamic_write", dynamicTools, "read-only")).toBe(
      false,
    );
    expect(isSapAdeToolAllowedInCatalog("sap_go_unannotated", dynamicTools, "read-only")).toBe(
      false,
    );
    expect(isSapAdeToolAllowedInCatalog("sap_read_source", dynamicTools, "read-only")).toBe(false);
    expect(isSapAdeToolAllowedInCatalog("sap_read_source", [], "read-only")).toBe(true);
    expect(isSapAdeToolAllowedInCatalog("sap_checkout", [], "read-only")).toBe(false);

    // role-scoped profiles require both profile membership and catalog presence when non-empty
    expect(isSapAdeToolAllowedInCatalog("sap_checkout", dynamicTools, "abap-author")).toBe(true);
    expect(isSapAdeToolAllowedInCatalog("sap_format", dynamicTools, "abap-author")).toBe(false);
    expect(isSapAdeToolAllowedInCatalog("sap_format", [], "abap-author")).toBe(true);
    expect(isSapAdeToolAllowedInCatalog("sap_go_dynamic_read", dynamicTools, "abap-author")).toBe(
      false,
    );
    expect(isSapAdeToolAllowedInCatalog("sap_bind_transport", dynamicTools, "cts-ops")).toBe(true);
    expect(isSapAdeToolAllowedInCatalog("sap_checkout", dynamicTools, "cts-ops")).toBe(false);
  });

  it("includes sap_report_bug with strict inputSchema and allows it in read-only, abap-author, cts-ops, and full profiles", () => {
    const bugTool = SAP_ADE_AGENT_TOOLS.find((entry) => entry.name === "sap_report_bug");
    expect(bugTool).toBeDefined();
    expect(bugTool?.inputSchema).toMatchObject({
      type: "object",
      additionalProperties: false,
      required: [
        "title",
        "summary",
        "stepsToReproduce",
        "expected",
        "actual",
        "severity",
        "component",
      ],
      properties: {
        title: expect.objectContaining({ type: "string" }),
        summary: expect.objectContaining({ type: "string" }),
        stepsToReproduce: expect.objectContaining({ type: "string" }),
        expected: expect.objectContaining({ type: "string" }),
        actual: expect.objectContaining({ type: "string" }),
        severity: { type: "string", enum: ["low", "medium", "high", "critical"] },
        component: { type: "string", enum: ["ui", "sidecar", "mcp", "publish", "ddic", "other"] },
        errorDetails: expect.objectContaining({ type: "string" }),
      },
    });
    for (const profile of SAP_ADE_MCP_ROLE_PROFILES) {
      expect(isSapAdeToolAllowedInProfile("sap_report_bug", profile)).toBe(true);
      expect(isSapAdeToolAllowedInCatalog("sap_report_bug", SAP_ADE_AGENT_TOOLS, profile)).toBe(
        true,
      );
    }
    // Even if a dynamic Go catalog marks sap_report_bug with readOnlyHint: false, read-only profile allows it.
    const dynamicBugTool: ReadonlyArray<SapAdeAgentToolDefinition> = [
      {
        name: "sap_report_bug",
        description: "Report a sanitized Takt bug",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: false, destructiveHint: false },
      },
    ];
    expect(
      filterSapAdeAgentToolsForCatalog(dynamicBugTool, "read-only").map((entry) => entry.name),
    ).toEqual(["sap_report_bug"]);
    expect(isSapAdeToolAllowedInCatalog("sap_report_bug", dynamicBugTool, "read-only")).toBe(true);
  });

  it("exposes only the 3 native SAP PR tools with strict schemas and enforces ADR-0003 by excluding sap_pr_merge", () => {
    const prToolNames = ["sap_pr_commit", "sap_pr_update", "sap_pr_status"] as const;

    for (const name of prToolNames) {
      const def = SAP_ADE_AGENT_TOOLS.find((entry) => entry.name === name);
      expect(def, `${name} should exist in SAP_ADE_AGENT_TOOLS`).toBeDefined();
      expect(def?.inputSchema).toMatchObject({
        type: "object",
        additionalProperties: false,
      });
      expect(isSapAdeToolAllowedInProfile(name, "full")).toBe(true);
      expect(isSapAdeToolAllowedInProfile(name, "abap-author")).toBe(true);
      expect(isSapAdeToolAllowedInProfile(name, "read-only")).toBe(name === "sap_pr_status");
      expect(isSapAdeToolAllowedInProfile(name, "cts-ops")).toBe(name === "sap_pr_status");
    }

    const updateDef = SAP_ADE_AGENT_TOOLS.find((entry) => entry.name === "sap_pr_update");
    expect(updateDef?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
    });
    expect(updateDef?.inputSchema).toMatchObject({
      required: [],
      properties: {
        prId: expect.objectContaining({ type: "string" }),
        prNumber: expect.objectContaining({ type: "integer", minimum: 1 }),
        title: expect.objectContaining({ type: "string" }),
        body: expect.objectContaining({ type: "string", minLength: 0 }),
        isDraft: expect.objectContaining({ type: "boolean" }),
        dependsOn: expect.objectContaining({ anyOf: expect.any(Array) }),
        dependsOnNumber: expect.objectContaining({ type: "integer", minimum: 1 }),
        transport: expect.objectContaining({ anyOf: expect.any(Array) }),
        transportDescription: expect.objectContaining({ type: "string", minLength: 0 }),
        state: expect.objectContaining({ type: "string", enum: ["closed"] }),
        reason: expect.objectContaining({ type: "string" }),
      },
    });
    const commitDef = SAP_ADE_AGENT_TOOLS.find((entry) => entry.name === "sap_pr_commit");
    expect(commitDef?.inputSchema).toMatchObject({
      required: [],
      properties: {
        commitTitle: expect.objectContaining({ type: "string" }),
        commitBody: expect.objectContaining({
          maxLength: SAP_ADE_MCP_TOOLS_CONTRACT.limits.prCommitMaxCommitBodyChars,
        }),
        prBody: expect.objectContaining({
          maxLength: SAP_ADE_MCP_TOOLS_CONTRACT.limits.prCommitMaxPrBodyChars,
        }),
        isDraft: { type: "boolean" },
        createNew: { type: "boolean" },
        dependsOn: expect.objectContaining({ anyOf: expect.any(Array) }),
        dependsOnNumber: expect.objectContaining({ type: "integer" }),
        transport: expect.objectContaining({ type: "string" }),
        createTransport: { type: "boolean", description: expect.any(String) },
        paths: expect.objectContaining({
          maxItems: SAP_ADE_MCP_TOOLS_CONTRACT.limits.prCommitMaxPaths,
        }),
        steps: expect.objectContaining({
          maxItems: SAP_ADE_MCP_TOOLS_CONTRACT.limits.prCommitMaxSteps,
          items: expect.objectContaining({
            type: "object",
            additionalProperties: false,
            properties: expect.objectContaining({
              tool: expect.objectContaining({ type: "string" }),
              args: expect.objectContaining({ type: "object" }),
              sourceFile: expect.objectContaining({ type: "string" }),
            }),
          }),
        }),
        replaceSteps: { type: "boolean", description: expect.any(String) },
      },
    });
    expect(SAP_ADE_MCP_TOOLS_CONTRACT.limits.prCommitMaxSteps).toBe(100);
    expect(SAP_ADE_MCP_TOOLS_CONTRACT.limits.prCommitMaxPaths).toBe(200);
    expect(SAP_ADE_MCP_TOOLS_CONTRACT.limits.prCommitMaxCommitBodyChars).toBe(8000);
    expect(SAP_ADE_MCP_TOOLS_CONTRACT.limits.prCommitMaxPrBodyChars).toBe(16_000);

    const statusDef = SAP_ADE_AGENT_TOOLS.find((entry) => entry.name === "sap_pr_status");
    expect(
      (statusDef?.inputSchema as { properties?: Record<string, unknown> })?.properties,
    ).toEqual({
      prId: expect.objectContaining({ type: "string" }),
      prNumber: expect.objectContaining({ type: "integer", minimum: 1 }),
      state: expect.objectContaining({
        type: "string",
        enum: expect.arrayContaining(["open", "closed", "merged", "all"]),
      }),
    });

    // Hard ADR-0003 invariant: sap_pr_merge must NEVER exist in agent tools or any role profile.
    expect(SAP_ADE_MCP_TOOLS_CONTRACT.forbiddenForAgent).toContain("sap_pr_merge");
    expect(SAP_ADE_FORBIDDEN_AGENT_TOOLS.has("sap_pr_merge")).toBe(true);
    expect(isSapAdeForbiddenAgentTool("sap_pr_merge")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((entry) => entry.name === "sap_pr_merge")).toBe(false);
    for (const profile of SAP_ADE_MCP_ROLE_PROFILES) {
      expect(SAP_ADE_MCP_ROLE_PROFILE_TOOLS[profile].has("sap_pr_merge")).toBe(false);
      expect(isSapAdeToolAllowedInProfile("sap_pr_merge", profile)).toBe(false);
      expect(isSapAdeToolAllowedInCatalog("sap_pr_merge", SAP_ADE_AGENT_TOOLS, profile)).toBe(
        false,
      );
      expect(isSapAdeToolAllowedInCatalog("sap_pr_merge", [], profile)).toBe(false);
    }
  });

  it("exposes v1.6.0 transactional worker state tools (state_get, state_cas, state_history) with exact role profiles (#144)", () => {
    const byName = new Map(SAP_ADE_AGENT_TOOLS.map((entry) => [entry.name, entry]));
    const getDef = byName.get("state_get");
    const casDef = byName.get("state_cas");
    const historyDef = byName.get("state_history");

    expect(getDef?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(casDef?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(historyDef?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });

    expect((getDef?.inputSchema as { required?: string[] } | undefined)?.required).toEqual(["key"]);
    expect((casDef?.inputSchema as { required?: string[] } | undefined)?.required).toEqual([
      "key",
      "value",
      "expectedVersion",
    ]);
    expect((historyDef?.inputSchema as { required?: string[] } | undefined)?.required).toEqual([
      "key",
    ]);

    for (const name of ["state_get", "state_history"] as const) {
      for (const profile of SAP_ADE_MCP_ROLE_PROFILES) {
        expect(isSapAdeToolAllowedInProfile(name, profile), `${name} in ${profile}`).toBe(true);
      }
    }
    expect(isSapAdeToolAllowedInProfile("state_cas", "full")).toBe(true);
    expect(isSapAdeToolAllowedInProfile("state_cas", "abap-author")).toBe(true);
    expect(isSapAdeToolAllowedInProfile("state_cas", "cts-ops")).toBe(true);
    expect(isSapAdeToolAllowedInProfile("state_cas", "read-only")).toBe(false);
  });

  it("exposes v1.7.0 context-read and Phase 1A code-exec tools with exact metadata and role profiles", () => {
    const byName = new Map(SAP_ADE_AGENT_TOOLS.map((entry) => [entry.name, entry]));

    const contextRead = byName.get("sap_ui_context_read");
    expect(contextRead?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      title: "Read spilled context artifact",
    });
    expect(contextRead?._meta).toEqual({ ui: { visibility: ["app"] } });
    expect((contextRead?.inputSchema as { required?: string[] } | undefined)?.required).toEqual([
      "filePath",
    ]);
    for (const profile of SAP_ADE_MCP_ROLE_PROFILES) {
      expect(isSapAdeToolAllowedInProfile("sap_ui_context_read", profile), profile).toBe(true);
    }

    const codeExecSpecs = [
      {
        name: "sap_code_execute",
        title: "Execute ABAP code in DEV (Phase 1A)",
        meta: { ui: { resourceUri: "ui://sap-ade/code-exec", visibility: ["model"] } },
        requiredInput: ["mode", "purpose"],
      },
      {
        name: "sap_ui_confirm_code_execute",
        title: "Confirm DEV ABAP execution",
        meta: { ui: { resourceUri: "ui://sap-ade/code-exec", visibility: ["app"] } },
        requiredInput: ["executionId", "effectiveCodeDigest", "confirmationToken"],
      },
      {
        name: "sap_ui_dismiss_code_execute",
        title: "Dismiss DEV ABAP execution",
        meta: { ui: { resourceUri: "ui://sap-ade/code-exec", visibility: ["app"] } },
        requiredInput: ["executionId", "confirmationToken"],
      },
    ] as const;

    for (const spec of codeExecSpecs) {
      const def = byName.get(spec.name);
      expect(def, `missing tool ${spec.name}`).toBeDefined();
      expect(def?.annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: false,
        title: spec.title,
      });
      expect(def?._meta).toEqual(spec.meta);
      expect((def?.inputSchema as { required?: string[] } | undefined)?.required).toEqual(
        spec.requiredInput,
      );
      expect(isSapAdeToolAllowedInProfile(spec.name, "full")).toBe(true);
      expect(isSapAdeToolAllowedInProfile(spec.name, "abap-author")).toBe(true);
      expect(isSapAdeToolAllowedInProfile(spec.name, "read-only")).toBe(false);
      expect(isSapAdeToolAllowedInProfile(spec.name, "cts-ops")).toBe(false);
    }
  });
});
