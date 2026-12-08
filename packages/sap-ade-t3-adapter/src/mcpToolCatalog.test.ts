import { describe, expect, it } from "@effect/vitest";

import {
  DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
  SAP_ADE_AGENT_TOOLS,
  SAP_ADE_MCP_ROLE_PROFILES,
  SAP_ADE_MCP_ROLE_PROFILE_TOOLS,
  filterSapAdeAgentTools,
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
  it("lists the 25 standard tools with unique names and object schemas", () => {
    expect(SAP_ADE_AGENT_TOOLS).toHaveLength(25);
    expect(new Set(SAP_ADE_AGENT_TOOLS.map((tool) => tool.name)).size).toBe(25);
    for (const tool of SAP_ADE_AGENT_TOOLS) {
      expect(tool.inputSchema, tool.name).toMatchObject({
        type: "object",
        additionalProperties: false,
      });
    }
  });

  it("never requires a field that the same object does not define", () => {
    for (const tool of SAP_ADE_AGENT_TOOLS) {
      assertRequiredMatchesProperties(tool.inputSchema, tool.name);
    }
  });

  it("keeps the publish-batch step properties satisfiable", () => {
    const tool = SAP_ADE_AGENT_TOOLS.find((entry) => entry.name === "sap_propose_publish_batch");
    const schema = tool?.inputSchema as
      | { properties?: { steps?: { items?: Record<string, unknown> } } }
      | undefined;
    const step = schema?.properties?.steps?.items;
    expect(step?.required).toEqual([]);
    expect(step?.properties).toMatchObject({
      name: expect.any(Object),
      localSource: expect.any(Object),
    });
  });

  it("filters tools by role profile and preserves full catalog by default", () => {
    expect(DEFAULT_SAP_ADE_MCP_ROLE_PROFILE).toBe("full");
    expect(SAP_ADE_MCP_ROLE_PROFILES).toEqual(["full", "read-only", "abap-author", "cts-ops"]);

    expect(filterSapAdeAgentTools(SAP_ADE_AGENT_TOOLS)).toHaveLength(25);
    expect(filterSapAdeAgentTools(SAP_ADE_AGENT_TOOLS, "full")).toHaveLength(25);

    const readOnly = filterSapAdeAgentTools(SAP_ADE_AGENT_TOOLS, "read-only");
    expect(readOnly).toHaveLength(17);
    for (const tool of readOnly) {
      expect(
        (tool.annotations as { readonly readOnlyHint?: boolean } | undefined)?.readOnlyHint,
      ).toBe(true);
    }
    expect(isSapAdeToolAllowedInProfile("sap_read_source", "read-only")).toBe(true);
    expect(isSapAdeToolAllowedInProfile("sap_checkout", "read-only")).toBe(false);
    expect(isSapAdeToolAllowedInProfile("sap_propose_local_changes", "read-only")).toBe(false);

    const author = filterSapAdeAgentTools(SAP_ADE_AGENT_TOOLS, "abap-author");
    const authorNames = new Set(author.map((entry) => entry.name));
    expect(authorNames.has("sap_checkout")).toBe(true);
    expect(authorNames.has("sap_format")).toBe(true);
    expect(authorNames.has("sap_check")).toBe(true);
    expect(authorNames.has("sap_propose_local_changes")).toBe(true);
    expect(authorNames.has("sap_request_approval")).toBe(true);
    expect(authorNames.has("sap_bind_transport")).toBe(false);
    expect(authorNames.has("sap_request_transport")).toBe(false);
    expect(authorNames.has("sap_operation_propose")).toBe(false);

    const cts = filterSapAdeAgentTools(SAP_ADE_AGENT_TOOLS, "cts-ops");
    const ctsNames = new Set(cts.map((entry) => entry.name));
    expect(ctsNames.has("sap_bind_transport")).toBe(true);
    expect(ctsNames.has("sap_request_transport")).toBe(true);
    expect(ctsNames.has("sap_operations_catalog")).toBe(true);
    expect(ctsNames.has("sap_operation_propose")).toBe(true);
    expect(ctsNames.has("sap_propose_publish_batch")).toBe(true);
    expect(ctsNames.has("sap_checkout")).toBe(false);
    expect(ctsNames.has("sap_format")).toBe(false);
    expect(ctsNames.has("sap_request_approval")).toBe(false);

    const union = new Set([
      ...SAP_ADE_MCP_ROLE_PROFILE_TOOLS["read-only"],
      ...SAP_ADE_MCP_ROLE_PROFILE_TOOLS["abap-author"],
      ...SAP_ADE_MCP_ROLE_PROFILE_TOOLS["cts-ops"],
    ]);
    expect([...union].sort()).toEqual(SAP_ADE_AGENT_TOOLS.map((entry) => entry.name).sort());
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
});
