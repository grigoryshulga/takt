import type { SapAdeAgentToolDefinition } from "@sap-ade/core";

const text = (
  maxLength: number,
  pattern?: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> => ({
  type: "string",
  minLength: 1,
  maxLength,
  ...(pattern === undefined ? {} : { pattern }),
  ...extra,
});

const integer = (minimum: number, maximum: number): Record<string, unknown> => ({
  type: "integer",
  minimum,
  maximum,
});

const listOf = (
  maxLength: number,
  pattern: string | undefined,
  maxItems: number,
): Record<string, unknown> => ({
  type: "array",
  items: text(maxLength, pattern),
  minItems: 1,
  maxItems,
});

const objectSchema = (
  properties: Record<string, unknown>,
  required: ReadonlyArray<string> = [],
): Record<string, unknown> => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

const objectRef = {
  type: text(12, "^[A-Za-z]+$"),
  name: text(40, "^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+$"),
};

const operation = {
  name: text(60, "^sap_[a-z0-9_]+$"),
  arguments: { type: "object" },
  argsFile: text(2048),
};

const tool = (
  name: string,
  description: string,
  inputSchema: Record<string, unknown> = objectSchema({}),
  readOnlyHint = true,
): SapAdeAgentToolDefinition => ({
  name,
  description,
  inputSchema,
  annotations: { readOnlyHint, destructiveHint: false },
});

/**
 * The 25 SAP agent tools as `worker/agent-mcp.mjs` defines them. The HTTP MCP route falls back
 * to this catalog when the vendored core exports neither `listTools` nor a tool map.
 */
export const SAP_ADE_AGENT_TOOLS: ReadonlyArray<SapAdeAgentToolDefinition> = [
  tool("sap_task_context", "Read the current worktree, SAP profile and linked transports."),
  tool(
    "sap_search",
    "Search the bound SAP repository by name or mask.",
    objectSchema({ query: text(60), type: text(4, "^[A-Z0-9]{4}$") }, ["query"]),
  ),
  tool(
    "sap_read_source",
    "Read active SAP source, optionally a class method or local part.",
    objectSchema(
      {
        ...objectRef,
        method: text(61),
        part: { type: "string", enum: ["LOCALS_DEF", "LOCALS_IMP", "MACROS", "TESTCLASSES"] },
        startLine: integer(1, 1_000_000),
      },
      ["type", "name"],
    ),
  ),
  tool(
    "sap_checkout",
    "Check out an existing SAP object and record its Git baseline in this worktree.",
    objectSchema({ ...objectRef, transport: text(20, "^[A-Za-z0-9]+$") }, ["type", "name"]),
    false,
  ),
  tool(
    "sap_check",
    "Check a checked-out local source in an SAP buffer.",
    objectSchema(
      {
        type: {
          type: "string",
          enum: ["CLASS", "INTERFACE", "REPORT", "INCLUDE", "FUNCTION"],
        },
        name: objectRef.name,
      },
      ["name"],
    ),
  ),
  tool(
    "sap_bind_transport",
    "Link an existing SAP transport to the worktree and read a page of its objects.",
    objectSchema({ transport: text(20, "^[A-Za-z0-9]+$"), offset: integer(0, 1_000_000) }, [
      "transport",
    ]),
    false,
  ),
  tool(
    "sap_request_transport",
    "Propose creating an SAP transport for a developer to confirm.",
    objectSchema({ text: text(60), packageName: text(30) }, ["text"]),
    false,
  ),
  tool(
    "sap_transport_status",
    "Read the status of a transport proposal in this worktree.",
    objectSchema({ id: text(36, "^[a-f0-9-]{36}$") }, ["id"]),
  ),
  tool(
    "sap_request_approval",
    "Send a local single-method change for review and confirmation.",
    objectSchema(
      {
        name: text(30),
        description: text(500),
        transport: text(20, "^[A-Za-z0-9]+$"),
        title: text(80),
      },
      ["name", "description"],
    ),
    false,
  ),
  tool(
    "sap_review_status",
    "Read the review and verified SAP and CTS outcome of a single-method upload.",
    objectSchema({ id: text(36, "^[a-f0-9-]{36}$") }, ["id"]),
  ),
  tool("sap_operations_catalog", "List SAP operation names, input schemas, and approval rules."),
  tool(
    "sap_operation_read",
    "Run a read or preview from sap_operations_catalog in the current SAP worktree.",
    objectSchema(operation, ["name"]),
  ),
  tool(
    "sap_operation_propose",
    "Prepare an SAP change from sap_operations_catalog for developer confirmation.",
    objectSchema({ ...operation, title: text(80), description: text(300) }, ["name"]),
    false,
  ),
  tool(
    "sap_operation_status",
    "Read the status of a SAP operation proposed in this worktree.",
    objectSchema({ id: text(64, "^[a-f0-9]{64}$") }, ["id"]),
  ),
  tool(
    "sap_run_unit_tests",
    "Run ABAP Unit tests for a class, report, program or function group.",
    objectSchema(
      {
        type: {
          type: "string",
          enum: ["CLASS", "REPORT", "PROGRAM", "FUGR", "FUNCTION_GROUP"],
        },
        name: text(40),
        runMode: text(1, "^[A-Za-z]$"),
      },
      ["type", "name"],
    ),
  ),
  tool(
    "sap_table_definition",
    "Read the fields of a DDIC table or structure.",
    objectSchema({ name: text(30, "^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+$") }, ["name"]),
  ),
  tool(
    "sap_table_data",
    "Read bounded SE16 rows from a table, optionally filtered and projected.",
    objectSchema(
      {
        table: text(30, "^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+$"),
        fields: {
          anyOf: [
            listOf(30, "^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+$", 100),
            text(3100, undefined, { allowControls: true }),
          ],
        },
        where: text(2048, undefined, { allowControls: true }),
        maxRows: integer(1, 500),
      },
      ["table"],
    ),
  ),
  tool(
    "sap_where_used",
    "Find cross-references to an SAP repository object.",
    objectSchema(
      {
        name: text(40),
        maxResults: integer(1, 500),
        contextLines: integer(1, 20),
      },
      ["name"],
    ),
  ),
  tool(
    "sap_definition",
    "Resolve an ABAP symbol or source line to its definition.",
    objectSchema(
      {
        objectType: {
          type: "string",
          enum: ["CLASS", "INTERFACE", "FUNCTION", "REPORT", "INCLUDE"],
        },
        objectName: text(40),
        symbol: text(120, undefined, { allowControls: true }),
        lineText: text(2048, undefined, { allowControls: true }),
      },
      ["objectType", "objectName", "symbol"],
    ),
  ),
  tool(
    "sap_source_search",
    "Search ABAP source text within named packages.",
    objectSchema(
      {
        query: text(512, undefined, { allowControls: true }),
        packages: listOf(30, "^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+$", 10),
        regex: { type: "boolean" },
        maxResults: integer(1, 500),
      },
      ["query", "packages"],
    ),
  ),
  tool(
    "sap_outline",
    "Read a lightweight outline of a class or interface.",
    objectSchema(
      {
        name: text(30, "^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+$"),
        type: { type: "string", enum: ["CLASS", "INTERFACE"] },
      },
      ["name"],
    ),
  ),
  tool(
    "sap_class_overview",
    "Read a full class or interface overview including parameter descriptions.",
    objectSchema({ name: text(30, "^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+$") }, ["name"]),
  ),
  tool(
    "sap_propose_local_changes",
    "Propose checked-out local source files for developer confirmation.",
    objectSchema(
      {
        paths: listOf(1024, undefined, 10),
        transport: text(20, "^[A-Za-z0-9]+$"),
        title: text(80),
        description: text(300),
      },
      ["paths", "description"],
    ),
    false,
  ),
  tool(
    "sap_propose_publish_batch",
    "Propose one dependency-ordered batch of DDIC and local source changes.",
    objectSchema(
      {
        steps: {
          type: "array",
          items: objectSchema({
            name: text(60, "^sap_[a-z0-9_]+$"),
            args: { type: "object" },
            argsFile: text(2048),
            localSource: objectSchema(
              {
                path: text(1024),
                transport: text(20, "^[A-Za-z0-9]+$"),
                description: text(60),
              },
              ["path"],
            ),
          }),
          minItems: 1,
          maxItems: 25,
        },
        transport: text(20, "^[A-Za-z0-9]+$"),
        title: text(80),
        description: text(300),
      },
      ["steps"],
    ),
    false,
  ),
  tool(
    "sap_format",
    "Format local ABAP 7.02 source files in this worktree deterministically.",
    objectSchema(
      {
        paths: listOf(1024, undefined, 20),
        write: { type: "boolean" },
        indentSize: integer(2, 4),
        keywordCase: { type: "string", enum: ["preserve", "upper", "lower"] },
        includeDiff: { type: "boolean" },
      },
      ["paths"],
    ),
    false,
  ),
];

// Server-side agent-mcp.mjs validates these constraints on tools/call; advertising them in
// tools/list inflates schema bytes and causes ACP clients with global tool budgets (such as
// Antigravity ACP) to evict the larger proposal tools.
const COMPACT_STRIPPED_SCHEMA_KEYS = new Set([
  "pattern",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "minItems",
  "maxItems",
  "allowControls",
  "additionalProperties",
]);

const COMPACT_TOOL_DESCRIPTIONS: Readonly<Record<string, string>> = {
  sap_check: "Syntax-check a checked-out local source in SAP buffer.",
  sap_format: "Format local ABAP 7.02 files (check mode by default; write:true to update).",
  sap_operation_propose:
    "Propose a catalog SAP change for approval. Pass arguments or argsFile, plus title and description.",
  sap_operation_read: "Run a read/preview catalog operation via arguments or argsFile.",
  sap_propose_local_changes:
    "Propose checked-out local source paths for approval as a dependency-ordered batch.",
  sap_propose_publish_batch:
    "Propose a batch of catalog steps and/or localSource files for approval.",
  sap_request_approval: "Propose a local single-method change for developer approval.",
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const compactJsonSchema = (value: unknown, insideProperty = false): unknown => {
  if (!isPlainObject(value)) return value;
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (COMPACT_STRIPPED_SCHEMA_KEYS.has(key)) continue;
    if (insideProperty && key === "description") continue;
    if (key === "required" && Array.isArray(entry) && entry.length === 0) continue;
    if (key === "properties" && isPlainObject(entry)) {
      const properties: Record<string, unknown> = {};
      for (const [propName, propSchema] of Object.entries(entry)) {
        properties[propName] = compactJsonSchema(propSchema, true);
      }
      result[key] = properties;
    } else if (key === "items") {
      result[key] = compactJsonSchema(entry, false);
    } else if ((key === "anyOf" || key === "oneOf" || key === "allOf") && Array.isArray(entry)) {
      result[key] = entry.map((branch) => compactJsonSchema(branch, false));
    } else {
      result[key] = entry;
    }
  }
  return result;
};

export const compactMcpTool = (toolEntry: unknown): unknown => {
  if (!isPlainObject(toolEntry)) return toolEntry;
  const name = typeof toolEntry.name === "string" ? toolEntry.name : undefined;
  const description =
    name !== undefined && Object.hasOwn(COMPACT_TOOL_DESCRIPTIONS, name)
      ? COMPACT_TOOL_DESCRIPTIONS[name]
      : toolEntry.description;
  const inputSchema =
    toolEntry.inputSchema === undefined ? undefined : compactJsonSchema(toolEntry.inputSchema);
  return {
    ...toolEntry,
    ...(description === undefined ? {} : { description }),
    ...(inputSchema === undefined ? {} : { inputSchema }),
  };
};

export const compactMcpTools = (tools: ReadonlyArray<unknown>): ReadonlyArray<unknown> =>
  tools.map(compactMcpTool);

export const compactToolsListResponse = (response: unknown): unknown => {
  if (!isPlainObject(response) || !isPlainObject(response.result)) return response;
  if (!Array.isArray(response.result.tools)) return response;
  return {
    ...response,
    result: {
      ...response.result,
      tools: compactMcpTools(response.result.tools),
    },
  };
};
