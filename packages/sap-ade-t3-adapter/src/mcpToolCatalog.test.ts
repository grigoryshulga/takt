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

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const assertRequiredMatchesProperties = (schema: unknown, path: string): void => {
  if (!isRecord(schema)) return;
  if (Array.isArray(schema.required)) {
    const props = isRecord(schema.properties) ? schema.properties : {};
    for (const field of schema.required) {
      expect(
        typeof field === "string" && Object.hasOwn(props, field),
        `${path}.${String(field)}`,
      ).toBe(true);
    }
  }
  if (isRecord(schema.properties)) {
    for (const [k, v] of Object.entries(schema.properties))
      assertRequiredMatchesProperties(v, `${path}.${k}`);
  }
  if (isRecord(schema.items)) assertRequiredMatchesProperties(schema.items, `${path}[]`);
  for (const kw of ["anyOf", "oneOf", "allOf"]) {
    if (Array.isArray(schema[kw])) {
      schema[kw].forEach((b, i) => assertRequiredMatchesProperties(b, `${path}.${kw}[${i}]`));
    }
  }
};

describe("SAP ADE fallback MCP tool catalog", () => {
  const byName = new Map(SAP_ADE_AGENT_TOOLS.map((t) => [t.name, t]));

  it("validates 45 SSOT tools, wrapped outputSchemas, valid required fields, and targetEnv support", () => {
    expect(SAP_ADE_AGENT_TOOLS).toHaveLength(45);
    expect(byName.size).toBe(45);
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
            properties: expect.objectContaining({ spilled: { type: "boolean", const: true } }),
          }),
          expect.objectContaining({
            properties: expect.objectContaining({
              structuredContentTruncated: { type: "boolean", const: true },
            }),
          }),
        ],
      });
      assertRequiredMatchesProperties(tool.inputSchema, tool.name);
      assertRequiredMatchesProperties(tool.outputSchema, `${tool.name}.outputSchema`);
    }

    for (const name of [
      "sap_search",
      "sap_read_source",
      "sap_transport_status",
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
    ]) {
      const props = (
        byName.get(name)?.inputSchema as { properties?: Record<string, unknown> } | undefined
      )?.properties;
      expect(props?.targetEnv, name).toMatchObject({
        type: "string",
        pattern: expect.stringContaining("DEV_DATA"),
      });
    }
  });

  it("forbids removed legacy tools and sap_pr_merge (ADR-0003) across every role profile", () => {
    expect(SAP_ADE_MCP_TOOLS_CONTRACT.forbiddenForAgent).toContain("sap_pr_merge");
    expect(SAP_ADE_FORBIDDEN_AGENT_TOOLS.has("sap_pr_merge")).toBe(true);
    expect(isSapAdeForbiddenAgentTool("sap_pr_merge")).toBe(true);

    for (const name of [
      "sap_pr_merge",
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
    ]) {
      expect(byName.has(name), name).toBe(false);
      for (const profile of SAP_ADE_MCP_ROLE_PROFILES) {
        expect(isSapAdeToolAllowedInProfile(name, profile), `${name}:${profile}`).toBe(false);
        expect(
          isSapAdeToolAllowedInCatalog(name, SAP_ADE_AGENT_TOOLS, profile),
          `${name}:cat:${profile}`,
        ).toBe(false);
        expect(isSapAdeToolAllowedInCatalog(name, [], profile), `${name}:empty:${profile}`).toBe(
          false,
        );
      }
    }
  });

  it("enforces key tool contracts (PR limits, state_*, data explorer, code_execute, sap_report_bug)", () => {
    expect(SAP_ADE_MCP_TOOLS_CONTRACT.limits).toMatchObject({
      prCommitMaxSteps: 100,
      prCommitMaxPaths: 200,
      prCommitMaxCommitBodyChars: 8000,
      prCommitMaxPrBodyChars: 16_000,
    });
    expect(
      (byName.get("sap_pr_commit")?.inputSchema as { properties?: Record<string, unknown> })
        ?.properties,
    ).toMatchObject({
      commitBody: { maxLength: 8000 },
      prBody: { maxLength: 16_000 },
      paths: { maxItems: 200 },
      steps: { maxItems: 100 },
      replaceSteps: { type: "boolean" },
    });
    expect(byName.get("sap_pr_update")?.annotations).toMatchObject({ readOnlyHint: false });
    expect(
      (byName.get("sap_pr_status")?.inputSchema as { properties?: Record<string, unknown> })
        ?.properties,
    ).toMatchObject({
      prId: { type: "string" },
      prNumber: { type: "integer", minimum: 1 },
      state: { type: "string" },
    });

    const contractSpecs = [
      {
        name: "sap_change_package",
        ro: false,
        req: ["objectType", "objectName", "targetPackage"],
        profiles: [true, false, false, true],
      },
      {
        name: "sap_dataset_fetch",
        ro: true,
        req: ["table"],
        meta: { ui: { resourceUri: "ui://sap-ade/data-explorer", visibility: ["model", "app"] } },
        profiles: [true, true, true, false],
      },
      {
        name: "sap_dataset_query",
        ro: true,
        req: ["sql"],
        meta: { ui: { resourceUri: "ui://sap-ade/data-explorer", visibility: ["model", "app"] } },
        profiles: [true, true, true, false],
      },
      {
        name: "sap_query_benchmark",
        ro: true,
        req: ["table", "variants"],
        meta: { ui: { resourceUri: "ui://sap-ade/benchmark", visibility: ["model", "app"] } },
        profiles: [true, true, true, false],
      },
      {
        name: "sap_ui_context_read",
        ro: true,
        req: ["filePath"],
        meta: { ui: { visibility: ["app"] } },
        profiles: [true, true, true, true],
      },
      {
        name: "sap_code_execute",
        ro: false,
        req: ["mode", "purpose"],
        meta: { ui: { resourceUri: "ui://sap-ade/code-exec", visibility: ["model"] } },
        profiles: [true, false, true, false],
      },
      {
        name: "sap_ui_confirm_code_execute",
        ro: false,
        req: ["executionId", "effectiveCodeDigest", "confirmationToken"],
        profiles: [true, false, true, false],
      },
      {
        name: "sap_ui_dismiss_code_execute",
        ro: false,
        req: ["executionId", "confirmationToken"],
        profiles: [true, false, true, false],
      },
      { name: "state_get", ro: true, req: ["key"], profiles: [true, true, true, true] },
      {
        name: "state_cas",
        ro: false,
        req: ["key", "value", "expectedVersion"],
        profiles: [true, false, true, true],
      },
      { name: "state_history", ro: true, req: ["key"], profiles: [true, true, true, true] },
      {
        name: "sap_report_bug",
        ro: false,
        req: [
          "title",
          "summary",
          "stepsToReproduce",
          "expected",
          "actual",
          "severity",
          "component",
        ],
        profiles: [true, true, true, true],
      },
      {
        name: "sap_bind_system",
        ro: true,
        req: ["profileId"],
        profiles: [true, false, true, false],
      },
    ] as const;

    for (const spec of contractSpecs) {
      const def = byName.get(spec.name);
      expect(def, spec.name).toBeDefined();
      expect((def?.inputSchema as { required?: string[] })?.required ?? []).toEqual(spec.req);
      if ("meta" in spec) expect(def?._meta).toEqual(spec.meta);
      if (spec.name !== "sap_report_bug" && spec.name !== "sap_bind_system") {
        expect(def?.annotations).toMatchObject({ readOnlyHint: spec.ro, destructiveHint: false });
      }
      SAP_ADE_MCP_ROLE_PROFILES.forEach((profile, idx) => {
        expect(isSapAdeToolAllowedInProfile(spec.name, profile), `${spec.name}:${profile}`).toBe(
          spec.profiles[idx],
        );
      });
    }
  });

  it("parses role profiles fail-closed and filters static, passthrough, and dynamic Go catalogs", () => {
    expect(DEFAULT_SAP_ADE_MCP_ROLE_PROFILE).toBe("full");
    expect(SAP_ADE_MCP_ROLE_PROFILES).toEqual(["full", "read-only", "abap-author", "cts-ops"]);
    expect(parseSapAdeMcpRoleProfile("  ABAP-AUTHOR ")).toBe("abap-author");
    expect(parseSapAdeMcpRoleProfile("unknown")).toBeNull();
    expect(resolveSapAdeMcpRoleProfile("   ", "read-only")).toBe("read-only");
    expect(() => resolveSapAdeMcpRoleProfile("admin")).toThrow(
      /Unsupported SAP ADE MCP role profile/,
    );

    expect(filterSapAdeAgentTools(SAP_ADE_AGENT_TOOLS)).toHaveLength(45);
    const readOnly = filterSapAdeAgentTools(SAP_ADE_AGENT_TOOLS, "read-only");
    expect(readOnly).toHaveLength(34);
    for (const t of readOnly)
      expect((t.annotations as { readOnlyHint?: boolean })?.readOnlyHint).toBe(true);

    // Union of role profiles equals full catalog (45 static + 20 passthrough = 65)
    expect(SAP_ADE_PASSTHROUGH_TOOLS).toHaveLength(20);
    const union = new Set([
      ...SAP_ADE_MCP_ROLE_PROFILE_TOOLS["read-only"],
      ...SAP_ADE_MCP_ROLE_PROFILE_TOOLS["abap-author"],
      ...SAP_ADE_MCP_ROLE_PROFILE_TOOLS["cts-ops"],
    ]);
    expect([...SAP_ADE_MCP_ROLE_PROFILE_TOOLS.full].sort()).toEqual([...union].sort());

    const fullDynamic: SapAdeAgentToolDefinition[] = [
      ...SAP_ADE_AGENT_TOOLS,
      ...Object.entries(SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS).map(([name, annotations]) => ({
        name,
        description: `Dynamic ${name}`,
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        annotations,
      })),
    ];
    expect(filterSapAdeAgentToolsForCatalog(fullDynamic, "full")).toHaveLength(65);
    expect(filterSapAdeAgentToolsForCatalog(fullDynamic, "read-only")).toHaveLength(52);
    expect(filterSapAdeAgentToolsForCatalog(fullDynamic, "abap-author")).toHaveLength(60);
    expect(filterSapAdeAgentToolsForCatalog(fullDynamic, "cts-ops")).toHaveLength(22);

    // Passthrough tools allowed by profile pass even when startup catalog has only static tools
    expect(isSapAdeToolAllowedInCatalog("sap_list_dumps", SAP_ADE_AGENT_TOOLS, "read-only")).toBe(
      true,
    );
    expect(isSapAdeToolAllowedInCatalog("sap_call_abap", SAP_ADE_AGENT_TOOLS, "read-only")).toBe(
      false,
    );
    expect(isSapAdeToolAllowedInCatalog("sap_call_abap", SAP_ADE_AGENT_TOOLS, "abap-author")).toBe(
      true,
    );
    expect(
      isSapAdeToolAllowedInCatalog("sap_transport_import_history", SAP_ADE_AGENT_TOOLS, "cts-ops"),
    ).toBe(true);
    expect(isSapAdeToolAllowedInCatalog("sap_list_dumps", SAP_ADE_AGENT_TOOLS, "cts-ops")).toBe(
      false,
    );

    // Dynamic Go-provided catalog respects annotations & overrides (sap_report_bug allowed in read-only, sap_bind_system excluded)
    const customDynamic: SapAdeAgentToolDefinition[] = [
      {
        name: "sap_go_read",
        description: "r",
        inputSchema: { type: "object" },
        annotations: { readOnlyHint: true, destructiveHint: false },
      },
      {
        name: "sap_go_write",
        description: "w",
        inputSchema: { type: "object" },
        annotations: { readOnlyHint: false, destructiveHint: false },
      },
      { name: "sap_go_unannotated", description: "u", inputSchema: { type: "object" } },
      {
        name: "sap_report_bug",
        description: "b",
        inputSchema: { type: "object" },
        annotations: { readOnlyHint: false, destructiveHint: false },
      },
      {
        name: "sap_bind_system",
        description: "s",
        inputSchema: { type: "object" },
        annotations: { readOnlyHint: true, destructiveHint: false },
      },
    ];
    expect(filterSapAdeAgentToolsForCatalog(customDynamic, "read-only").map((t) => t.name)).toEqual(
      ["sap_go_read", "sap_report_bug"],
    );
    expect(isSapAdeToolAllowedInCatalog("sap_go_read", customDynamic, "read-only")).toBe(true);
    expect(isSapAdeToolAllowedInCatalog("sap_go_write", customDynamic, "read-only")).toBe(false);
    expect(isSapAdeToolAllowedInCatalog("sap_go_unannotated", customDynamic, "read-only")).toBe(
      false,
    );
    expect(isSapAdeToolAllowedInCatalog("sap_bind_system", customDynamic, "read-only")).toBe(false);
    expect(isSapAdeToolAllowedInCatalog("sap_bind_system", customDynamic, "abap-author")).toBe(
      true,
    );
  });
});
