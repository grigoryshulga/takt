import { describe, expect, it } from "@effect/vitest";

import { SAP_ADE_AGENT_TOOLS, compactMcpTools } from "./mcpToolCatalog.ts";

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

  it("compacts advertised MCP schemas below 600 bytes per tool while keeping required fields intact", () => {
    const compacted = compactMcpTools(SAP_ADE_AGENT_TOOLS) as ReadonlyArray<{
      readonly name: string;
      readonly description: string;
      readonly inputSchema: Record<string, unknown>;
    }>;
    expect(compacted).toHaveLength(25);
    for (const tool of compacted) {
      assertRequiredMatchesProperties(tool.inputSchema, tool.name);
      const serializedBytes = Buffer.byteLength(
        JSON.stringify({
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
        }),
        "utf8",
      );
      expect(serializedBytes, `${tool.name} (${serializedBytes}B)`).toBeLessThanOrEqual(600);
    }
  });
});
