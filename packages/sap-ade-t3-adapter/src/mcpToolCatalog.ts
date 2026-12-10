import type { SapAdeAgentToolDefinition, SapAdeMcpRoleProfile } from "@sap-ade/core";

export type { SapAdeMcpRoleProfile };

export const DEFAULT_SAP_ADE_MCP_ROLE_PROFILE: SapAdeMcpRoleProfile = "full";

export const SAP_ADE_MCP_ROLE_PROFILES = [
  "full",
  "read-only",
  "abap-author",
  "cts-ops",
] as const satisfies ReadonlyArray<SapAdeMcpRoleProfile>;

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

const batchTransport = text(20, "^(?:[A-Za-z0-9]+|\\$NEW_TRANSPORT)$", {
  description:
    'Existing Workbench TRKORR or "$NEW_TRANSPORT" when creating a new transport as step 1.',
});

const createTransport = {
  ...objectSchema(
    {
      text: text(60, undefined, {
        description: "Short description for the new Workbench transport request.",
      }),
      packageName: text(30, undefined, {
        description: "Optional package name associated with the new transport.",
      }),
    },
    ["text"],
  ),
  description:
    'Create a new Workbench transport request as step 1 of this batch and automatically bind/assign it to all subsequent steps that omit transport or pass "$NEW_TRANSPORT".',
};

const operation = {
  name: text(60, "^sap_[a-z0-9_]+$"),
  arguments: { type: "object" },
  args: { type: "object" },
  argsFile: text(2048),
};

const SPILLED_RESULT_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  description:
    "Compact descriptor returned when a large tool response was spilled to .sap-ade/context/.",
  properties: {
    spilled: { type: "boolean", const: true },
    tool: { type: "string" },
    id: { type: "string" },
    filePath: { type: "string" },
    sapUri: { type: "string" },
    sizeBytes: { type: "integer", minimum: 0 },
    payloadBytes: { type: "integer", minimum: 0 },
    format: { type: "string", enum: ["json", "abap", "txt"] },
    metadata: { type: "object", additionalProperties: true },
    preview: { type: "string" },
    hint: { type: "string" },
  },
  required: [
    "spilled",
    "tool",
    "id",
    "filePath",
    "sizeBytes",
    "payloadBytes",
    "format",
    "metadata",
    "preview",
    "hint",
  ],
  additionalProperties: false,
};

const TRUNCATED_STRUCTURED_CONTENT_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  description:
    "Compact structuredContent descriptor returned when an unspilled response exceeds the structuredContent size limit; full JSON remains in content[0].text.",
  properties: {
    structuredContentTruncated: { type: "boolean", const: true },
    reason: {
      type: "string",
      enum: ["structured_content_limit_exceeded", "frame_size_limit"],
    },
    tool: { type: "string" },
    payloadBytes: { type: "integer", minimum: 0 },
    limitBytes: { type: "integer", minimum: 1 },
    metadata: { type: "object", additionalProperties: true },
    preview: { type: "string" },
    hint: { type: "string" },
  },
  required: [
    "structuredContentTruncated",
    "reason",
    "payloadBytes",
    "limitBytes",
    "preview",
    "hint",
  ],
  additionalProperties: false,
};

export const wrapSapAdeToolOutputSchema = (
  inline: Record<string, unknown> = { type: "object", additionalProperties: true },
): Record<string, unknown> => ({
  type: "object",
  oneOf: [
    {
      type: "object",
      ...inline,
      not: {
        anyOf: [{ required: ["spilled"] }, { required: ["structuredContentTruncated"] }],
      },
    },
    SPILLED_RESULT_OUTPUT_SCHEMA,
    TRUNCATED_STRUCTURED_CONTENT_OUTPUT_SCHEMA,
  ],
});

const tool = (
  name: string,
  description: string,
  inputSchema: Record<string, unknown> = objectSchema({}),
  readOnlyHint = true,
  outputSchema: Record<string, unknown> = wrapSapAdeToolOutputSchema(),
): SapAdeAgentToolDefinition => ({
  name,
  description,
  inputSchema,
  outputSchema,
  annotations: { readOnlyHint, destructiveHint: false },
});

/**
 * Baseline 27 SAP agent tool definitions used for MCP role-profile classification.
 * Runtime MCP `tools/list` (including per-tool `outputSchema`) comes dynamically from the Go sidecar (`sap-ade-sidecar host`).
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
    "Read active SAP source, optionally a single class method, a batch of class methods (methods[]), or a local part.",
    objectSchema(
      {
        ...objectRef,
        method: text(61),
        methods: listOf(61, undefined, 20),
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
    "Check one checked-out local source (by name/type) or a batch of local ABAP files (by paths[]) in an SAP buffer.",
    objectSchema({
      type: {
        type: "string",
        enum: ["CLASS", "INTERFACE", "REPORT", "INCLUDE", "FUNCTION"],
      },
      name: objectRef.name,
      paths: listOf(1024, undefined, 20),
    }),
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
    "Send a standalone transport proposal to SAP Worktree → Публикация. If you also have SAP objects to publish in the new transport, prefer sap_propose_publish_batch with createTransport so the developer confirms everything in one batch.",
    objectSchema({ text: text(60), packageName: text(30) }, ["text"]),
    false,
  ),
  tool(
    "sap_transport_status",
    "Read the status of a transport proposal in this worktree.",
    objectSchema(
      {
        id: {
          anyOf: [text(64, "^[a-f0-9]{64}$"), text(36, "^[a-f0-9-]{36}$")],
        },
      },
      ["id"],
    ),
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
    objectSchema(
      {
        id: {
          anyOf: [text(36, "^[a-f0-9-]{36}$"), text(64, "^[a-f0-9]{64}$")],
        },
      },
      ["id"],
    ),
  ),
  tool(
    "sap_operations_catalog",
    "List SAP operation names, categories, approval requirements, and (optionally) input schemas.",
    objectSchema({
      names: listOf(60, "^sap_[a-z0-9_]+$", 50),
      query: text(60),
      category: {
        type: "string",
        enum: [
          "read",
          "write",
          "ddic",
          "class",
          "function",
          "cts",
          "package",
          "bridge",
          "source",
          "lifecycle",
        ],
      },
      includeSchemas: { type: "boolean" },
    }),
  ),
  tool(
    "sap_operation_read",
    "Run a read or preview from sap_operations_catalog in the current SAP worktree.",
    objectSchema(operation, ["name"]),
  ),
  tool(
    "sap_operation_propose",
    "Prepare a single SAP change from sap_operations_catalog for SAP Worktree → Публикация. Pass arguments or a relative JSON file in the worktree. For multi-step changes or changes requiring a new transport, prefer sap_propose_publish_batch. Add title and description so the developer sees what changes and why.",
    objectSchema(
      { ...operation, title: text(80), description: text(300), dryRun: { type: "boolean" } },
      ["name"],
    ),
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
        dryRun: { type: "boolean" },
      },
      ["paths", "description"],
    ),
    false,
  ),
  tool(
    "sap_propose_publish_batch",
    'Propose one dependency-ordered batch for a single developer confirmation in SAP Worktree → Публикация. Batch-first rule: whenever a change spans multiple steps or needs a new transport request, submit one batch covering transport creation (createTransport or sap_create_transport step 1 with "$NEW_TRANSPORT"), packages, DDIC, structures, classes, class parts (TESTCLASSES/LOCALS_DEF/LOCALS_IMP/MACROS), class/interface components, function groups/modules, CTS recording, and activation.',
    objectSchema(
      {
        steps: {
          type: "array",
          items: objectSchema({
            name: text(60, "^sap_[a-z0-9_]+$"),
            args: { type: "object" },
            arguments: { type: "object" },
            argsFile: text(2048),
            transport: batchTransport,
            localSource: objectSchema(
              {
                path: text(1024),
                transport: batchTransport,
                description: text(60),
              },
              ["path"],
            ),
          }),
          minItems: 1,
          maxItems: 25,
        },
        createTransport,
        transport: batchTransport,
        title: text(80),
        description: text(300),
        dryRun: { type: "boolean" },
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
  tool(
    "sap_read_message_class",
    "Read numbered short texts of an SAP message class (T100 / SE91). Language defaults to R when omitted.",
    objectSchema(
      {
        name: text(20, "^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+$"),
        language: text(1, "^[A-Za-z0-9]$", {
          description: "One-character SAP language key (e.g. R, E, D). Defaults to R.",
        }),
      },
      ["name"],
    ),
    true,
  ),
  tool(
    "sap_context_pack",
    "Export a bounded read-only module context snapshot (ABAP sources, class overviews, and DDIC definitions) into .sap-ade/refs/ for fast local inspection instead of many individual sap_read_source calls.",
    objectSchema({
      objects: {
        type: "array",
        items: objectSchema(objectRef, ["type", "name"]),
        minItems: 1,
        maxItems: 50,
      },
      packageName: text(30, "^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+$"),
      transport: text(20, "^[A-Za-z0-9]+$"),
      includeDdic: { type: "boolean" },
      maxObjects: integer(1, 100),
      force: { type: "boolean" },
    }),
    true,
  ),
];

const isReadOnlyTool = (entry: SapAdeAgentToolDefinition): boolean =>
  typeof entry.annotations === "object" &&
  entry.annotations !== null &&
  (entry.annotations as { readonly readOnlyHint?: unknown }).readOnlyHint === true;

/**
 * Dynamic MCP passthrough tool annotations; kept separate from the 27 static baseline tools
 * because startup `initialize.mcpTools` omits per-worktree passthrough tools.
 */
export const SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS: Readonly<
  Record<string, { readonly readOnlyHint: boolean; readonly destructiveHint: boolean }>
> = Object.freeze({
  // 1. Diagnostics & system
  sap_list_dumps: { readOnlyHint: true, destructiveHint: false },
  sap_read_dump: { readOnlyHint: true, destructiveHint: false },
  sap_system_info: { readOnlyHint: true, destructiveHint: false },
  // 2. Enhancements & BAdI
  sap_search_enhancements: { readOnlyHint: true, destructiveHint: false },
  sap_read_enhancement_spot: { readOnlyHint: true, destructiveHint: false },
  sap_read_enhancement_implementation: { readOnlyHint: true, destructiveHint: false },
  sap_get_object_enhancements: { readOnlyHint: true, destructiveHint: false },
  // 3. Change documents, long texts & authorizations
  sap_read_change_documents: { readOnlyHint: true, destructiveHint: false },
  sap_read_long_text: { readOnlyHint: true, destructiveHint: false },
  sap_search_long_texts: { readOnlyHint: true, destructiveHint: false },
  sap_read_role: { readOnlyHint: true, destructiveHint: false },
  sap_search_roles: { readOnlyHint: true, destructiveHint: false },
  sap_list_user_roles: { readOnlyHint: true, destructiveHint: false },
  // 4. Landscape & version history
  sap_transport_import_history: { readOnlyHint: true, destructiveHint: false },
  sap_get_object_versions: { readOnlyHint: true, destructiveHint: false },
  sap_get_object_diff: { readOnlyHint: true, destructiveHint: false },
  // 5. Dynamic sandbox (FunctionExecuteTools)
  sap_get_rfc_interface: { readOnlyHint: true, destructiveHint: false },
  sap_get_method_interface: { readOnlyHint: true, destructiveHint: false },
  sap_execute_function_module: { readOnlyHint: false, destructiveHint: false },
  sap_call_abap: { readOnlyHint: false, destructiveHint: false },
});

export const SAP_ADE_PASSTHROUGH_TOOLS: ReadonlyArray<string> = Object.freeze(
  Object.keys(SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS),
);

const getPassthroughToolAnnotations = (
  toolName: string,
): { readonly readOnlyHint: boolean; readonly destructiveHint: boolean } | undefined =>
  Object.hasOwn(SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS, toolName)
    ? SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS[toolName]
    : undefined;

export const SAP_ADE_MCP_ROLE_PROFILE_TOOLS: Readonly<
  Record<SapAdeMcpRoleProfile, ReadonlySet<string>>
> = Object.freeze({
  full: new Set([...SAP_ADE_AGENT_TOOLS.map((entry) => entry.name), ...SAP_ADE_PASSTHROUGH_TOOLS]),
  "read-only": new Set([
    ...SAP_ADE_AGENT_TOOLS.filter(isReadOnlyTool).map((entry) => entry.name),
    ...SAP_ADE_PASSTHROUGH_TOOLS.filter(
      (name) => SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS[name]?.readOnlyHint === true,
    ),
  ]),
  "abap-author": new Set([
    "sap_task_context",
    "sap_search",
    "sap_read_source",
    "sap_checkout",
    "sap_check",
    "sap_request_approval",
    "sap_review_status",
    "sap_operation_status",
    "sap_run_unit_tests",
    "sap_table_definition",
    "sap_table_data",
    "sap_where_used",
    "sap_definition",
    "sap_source_search",
    "sap_outline",
    "sap_class_overview",
    "sap_propose_local_changes",
    "sap_format",
    "sap_read_message_class",
    "sap_context_pack",
    ...SAP_ADE_PASSTHROUGH_TOOLS,
  ]),
  "cts-ops": new Set([
    "sap_task_context",
    "sap_search",
    "sap_bind_transport",
    "sap_request_transport",
    "sap_transport_status",
    "sap_review_status",
    "sap_operations_catalog",
    "sap_operation_read",
    "sap_operation_propose",
    "sap_operation_status",
    "sap_table_definition",
    "sap_propose_publish_batch",
    "sap_system_info",
    "sap_transport_import_history",
    "sap_get_object_versions",
    "sap_get_object_diff",
  ]),
});

const PROFILE_SET = new Set<string>(SAP_ADE_MCP_ROLE_PROFILES);

export const parseSapAdeMcpRoleProfile = (value: unknown): SapAdeMcpRoleProfile | null => {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return PROFILE_SET.has(normalized) ? (normalized as SapAdeMcpRoleProfile) : null;
};

export const resolveSapAdeMcpRoleProfile = (
  value: unknown,
  fallback: SapAdeMcpRoleProfile = DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
): SapAdeMcpRoleProfile => {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "string" && value.trim().length === 0) return fallback;
  const parsed = parseSapAdeMcpRoleProfile(value);
  if (parsed === null) {
    throw new Error(
      `Unsupported SAP ADE MCP role profile: ${String(value)}. Expected one of: ${SAP_ADE_MCP_ROLE_PROFILES.join(", ")}.`,
    );
  }
  return parsed;
};

export const isSapAdeToolAllowedInProfile = (
  toolName: string,
  profile: SapAdeMcpRoleProfile = DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
): boolean => {
  if (profile === "full") return true;
  return SAP_ADE_MCP_ROLE_PROFILE_TOOLS[profile].has(toolName);
};

export const filterSapAdeAgentTools = <T extends { readonly name: string }>(
  tools: ReadonlyArray<T>,
  profile: SapAdeMcpRoleProfile = DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
): ReadonlyArray<T> => {
  if (profile === "full") return tools;
  const allowed = SAP_ADE_MCP_ROLE_PROFILE_TOOLS[profile];
  return tools.filter((entry) => allowed.has(entry.name));
};

export const filterSapAdeAgentToolsForCatalog = <T extends SapAdeAgentToolDefinition>(
  tools: ReadonlyArray<T>,
  profile: SapAdeMcpRoleProfile = DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
): ReadonlyArray<T> => {
  if (profile === "full") return tools;
  if (profile === "read-only") return tools.filter(isReadOnlyTool);
  const allowed = SAP_ADE_MCP_ROLE_PROFILE_TOOLS[profile];
  return tools.filter((entry) => allowed.has(entry.name));
};

export const isSapAdeToolAllowedInCatalog = (
  toolName: string,
  tools: ReadonlyArray<SapAdeAgentToolDefinition>,
  profile: SapAdeMcpRoleProfile = DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
): boolean => {
  const passthrough = getPassthroughToolAnnotations(toolName);
  if (profile === "full") {
    if (tools.length === 0) return true;
    return tools.some((entry) => entry.name === toolName) || passthrough !== undefined;
  }
  if (profile === "read-only") {
    if (tools.length === 0) {
      return isSapAdeToolAllowedInProfile(toolName, "read-only");
    }
    const entry = tools.find((candidate) => candidate.name === toolName);
    if (entry !== undefined) {
      return isReadOnlyTool(entry);
    }
    return (
      passthrough !== undefined &&
      passthrough.readOnlyHint === true &&
      SAP_ADE_MCP_ROLE_PROFILE_TOOLS["read-only"].has(toolName)
    );
  }
  if (!SAP_ADE_MCP_ROLE_PROFILE_TOOLS[profile].has(toolName)) {
    return false;
  }
  if (tools.length === 0) return true;
  return tools.some((entry) => entry.name === toolName) || passthrough !== undefined;
};
