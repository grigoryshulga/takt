import type { SapAdeAgentToolDefinition } from "@sap-ade/core";
import { describe, expect, it } from "@effect/vitest";

import {
  DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
  SAP_ADE_AGENT_TOOLS,
  SAP_ADE_MCP_ROLE_PROFILES,
  SAP_ADE_MCP_ROLE_PROFILE_TOOLS,
  SAP_ADE_PASSTHROUGH_TOOLS,
  SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS,
  filterSapAdeAgentTools,
  filterSapAdeAgentToolsForCatalog,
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
  it("lists the 47 standard tools with unique names, object inputSchemas, and wrapped outputSchemas", () => {
    expect(SAP_ADE_AGENT_TOOLS).toHaveLength(47);
    expect(new Set(SAP_ADE_AGENT_TOOLS.map((tool) => tool.name)).size).toBe(47);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_report_bug")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_read_message_class")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_context_pack")).toBe(true);
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_ui_confirm_publish_batch")).toBe(
      true,
    );
    expect(SAP_ADE_AGENT_TOOLS.some((tool) => tool.name === "sap_ui_dismiss_publish_batch")).toBe(
      true,
    );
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

  it("keeps the publish-batch step properties satisfiable and documents step-1 transport creation", () => {
    const tool = SAP_ADE_AGENT_TOOLS.find((entry) => entry.name === "sap_propose_publish_batch");
    const schema = tool?.inputSchema as
      | {
          properties?: {
            createTransport?: { required?: string[]; properties?: Record<string, unknown> };
            transport?: { pattern?: string };
            steps?: {
              items?: {
                required?: string[];
                properties?: {
                  name?: unknown;
                  transport?: { pattern?: string };
                  localSource?: { properties?: { transport?: { pattern?: string } } };
                };
              };
            };
          };
        }
      | undefined;
    const step = schema?.properties?.steps?.items;
    expect(step?.required).toEqual([]);
    expect(step?.properties).toMatchObject({
      name: expect.any(Object),
      transport: expect.any(Object),
      localSource: expect.any(Object),
    });
    expect(schema?.properties?.createTransport?.required).toEqual(["text"]);
    expect(schema?.properties?.createTransport?.properties).toMatchObject({
      text: expect.any(Object),
      packageName: expect.any(Object),
    });
    const transportPattern = new RegExp(schema?.properties?.transport?.pattern ?? "");
    expect(transportPattern.test("DEVK900123")).toBe(true);
    expect(transportPattern.test("$NEW_TRANSPORT")).toBe(true);
    const stepTransportPattern = new RegExp(step?.properties?.transport?.pattern ?? "");
    expect(stepTransportPattern.test("$NEW_TRANSPORT")).toBe(true);
    const localTransportPattern = new RegExp(
      step?.properties?.localSource?.properties?.transport?.pattern ?? "",
    );
    expect(localTransportPattern.test("$NEW_TRANSPORT")).toBe(true);

    expect(tool?.description).toContain("Batch-first");
    expect(tool?.description).toContain("createTransport");
    expect(tool?.description).toContain("$NEW_TRANSPORT");
    expect(tool?.description).toContain("TESTCLASSES");
    expect(tool?.description).toContain("activation");

    const requestTransport = SAP_ADE_AGENT_TOOLS.find(
      (entry) => entry.name === "sap_request_transport",
    );
    expect(requestTransport?.description).toContain("sap_propose_publish_batch");
    const operationPropose = SAP_ADE_AGENT_TOOLS.find(
      (entry) => entry.name === "sap_operation_propose",
    );
    expect(operationPropose?.description).toContain("sap_propose_publish_batch");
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
        enum: ["DEV", "TEST", "PRD"],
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
    const inspectOutput = (
      inspectTool?.outputSchema as { oneOf?: ReadonlyArray<Record<string, unknown>> } | undefined
    )?.oneOf?.[0];
    expect(inspectOutput).toMatchObject({
      type: "object",
      required: expect.arrayContaining(["trkorr", "tasks", "objects", "route"]),
    });

    const atcCheckTool = byName.get("sap_atc_check");
    const atcOutput = (
      atcCheckTool?.outputSchema as { oneOf?: ReadonlyArray<Record<string, unknown>> } | undefined
    )?.oneOf?.[0];
    expect(atcOutput).toMatchObject({
      type: "object",
      required: ["summary", "variant", "scope", "env", "findings"],
    });

    for (const [name, requiredInput] of [
      ["sap_ui_confirm_publish_batch", ["id", "reviewDigest", "confirmationToken", "confirmed"]],
      ["sap_ui_dismiss_publish_batch", ["id", "confirmationToken"]],
    ] as const) {
      const entry = byName.get(name);
      expect(entry, `missing tool ${name}`).toBeDefined();
      expect(entry?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
      expect(entry?._meta).toEqual({ ui: { visibility: ["app"] } });
      expect((entry?.inputSchema as { required?: string[] } | undefined)?.required).toEqual(
        requiredInput,
      );
      const output = (
        entry?.outputSchema as { oneOf?: ReadonlyArray<Record<string, unknown>> } | undefined
      )?.oneOf?.[0];
      expect(output).toMatchObject({
        type: "object",
        required: expect.arrayContaining(["id", "kind", "name", "state", "steps"]),
      });
      expect(isSapAdeToolAllowedInProfile(name, "full")).toBe(true);
      expect(isSapAdeToolAllowedInProfile(name, "cts-ops")).toBe(true);
      expect(isSapAdeToolAllowedInProfile(name, "read-only")).toBe(false);
      expect(isSapAdeToolAllowedInProfile(name, "abap-author")).toBe(false);
    }

    const changePackageTool = byName.get("sap_change_package");
    expect(changePackageTool).toBeDefined();
    expect(changePackageTool?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
    });
    expect(
      (changePackageTool?.inputSchema as { required?: string[] } | undefined)?.required,
    ).toEqual(["objectType", "objectName", "targetPackage"]);
    const changePackageOutput = (
      changePackageTool?.outputSchema as
        | { oneOf?: ReadonlyArray<Record<string, unknown>> }
        | undefined
    )?.oneOf?.[0];
    expect(changePackageOutput).toMatchObject({
      type: "object",
      required: [
        "status",
        "dryRun",
        "env",
        "objectType",
        "objectName",
        "oldPackage",
        "newPackage",
        "preview",
        "nextStep",
      ],
    });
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
        meta: { ui: { visibility: ["model", "app"] } },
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

    expect(filterSapAdeAgentTools(SAP_ADE_AGENT_TOOLS)).toHaveLength(47);
    expect(filterSapAdeAgentTools(SAP_ADE_AGENT_TOOLS, "full")).toHaveLength(47);

    const readOnly = filterSapAdeAgentTools(SAP_ADE_AGENT_TOOLS, "read-only");
    expect(readOnly).toHaveLength(32);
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
    expect(authorNames.has("sap_propose_local_changes")).toBe(true);
    expect(authorNames.has("sap_request_approval")).toBe(true);
    expect(authorNames.has("sap_bind_transport")).toBe(false);
    expect(authorNames.has("sap_request_transport")).toBe(false);
    expect(authorNames.has("sap_operation_propose")).toBe(false);
    expect(authorNames.has("sap_change_package")).toBe(false);

    const cts = filterSapAdeAgentTools(SAP_ADE_AGENT_TOOLS, "cts-ops");
    const ctsNames = new Set(cts.map((entry) => entry.name));
    expect(ctsNames.has("sap_bind_transport")).toBe(true);
    expect(ctsNames.has("sap_request_transport")).toBe(true);
    expect(ctsNames.has("sap_operations_catalog")).toBe(true);
    expect(ctsNames.has("sap_operation_propose")).toBe(true);
    expect(ctsNames.has("sap_propose_publish_batch")).toBe(true);
    expect(ctsNames.has("sap_change_package")).toBe(true);
    expect(ctsNames.has("sap_ui_confirm_publish_batch")).toBe(true);
    expect(ctsNames.has("sap_ui_dismiss_publish_batch")).toBe(true);
    expect(ctsNames.has("sap_read_message_class")).toBe(false);
    expect(ctsNames.has("sap_context_pack")).toBe(false);
    expect(ctsNames.has("sap_checkout")).toBe(false);
    expect(ctsNames.has("sap_format")).toBe(false);
    expect(ctsNames.has("sap_request_approval")).toBe(false);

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

    // full: 47 static + 20 passthrough = 67
    expect(filterSapAdeAgentToolsForCatalog(fullDynamicCatalog, "full")).toHaveLength(67);

    // read-only: 32 static read-only + 18 passthrough read-only = 50 (no sap_call_abap / sap_execute_function_module)
    const readOnlyList = filterSapAdeAgentToolsForCatalog(fullDynamicCatalog, "read-only");
    expect(readOnlyList).toHaveLength(50);
    const readOnlyNames = new Set(readOnlyList.map((entry) => entry.name));
    expect(readOnlyNames.has("sap_list_dumps")).toBe(true);
    expect(readOnlyNames.has("sap_get_rfc_interface")).toBe(true);
    expect(readOnlyNames.has("sap_get_method_interface")).toBe(true);
    expect(readOnlyNames.has("sap_execute_function_module")).toBe(false);
    expect(readOnlyNames.has("sap_call_abap")).toBe(false);

    // abap-author: 37 static + 20 passthrough = 57
    const authorList = filterSapAdeAgentToolsForCatalog(fullDynamicCatalog, "abap-author");
    expect(authorList).toHaveLength(57);
    const authorNames = new Set(authorList.map((entry) => entry.name));
    for (const name of SAP_ADE_PASSTHROUGH_TOOLS) {
      expect(authorNames.has(name), `abap-author should include ${name}`).toBe(true);
    }

    // cts-ops: 21 static + 4 landscape/version passthrough = 25
    const ctsList = filterSapAdeAgentToolsForCatalog(fullDynamicCatalog, "cts-ops");
    expect(ctsList).toHaveLength(25);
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

  it("exposes the 5 v1.3.0 SAP PR tools with strict schemas and enforces ADR-0003 by excluding sap_pr_merge", () => {
    const prToolNames = [
      "sap_pr_commit",
      "sap_pr_status",
      "sap_pr_update",
      "sap_pr_reply",
      "sap_pr_close",
    ] as const;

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

    const commitDef = SAP_ADE_AGENT_TOOLS.find((entry) => entry.name === "sap_pr_commit");
    expect(commitDef?.inputSchema).toMatchObject({
      required: ["commitTitle"],
      properties: {
        commitTitle: expect.objectContaining({ type: "string" }),
        createNew: { type: "boolean" },
        dependsOn: expect.objectContaining({ type: "integer" }),
        transport: expect.objectContaining({ type: "string" }),
        createTransport: expect.objectContaining({ type: "object" }),
      },
    });

    // Hard ADR-0003 invariant: sap_pr_merge must NEVER exist in agent tools or any role profile.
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
});
