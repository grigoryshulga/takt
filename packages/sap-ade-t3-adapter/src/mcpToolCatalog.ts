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

const prTransport = text(32, "^(?:[A-Za-z0-9]+|\\$NEW_TRANSPORT|\\$INHERIT_PARENT_TRANSPORT)$", {
  description:
    'Existing Workbench TRKORR, "$NEW_TRANSPORT", or "$INHERIT_PARENT_TRANSPORT" for stacked SAP PRs.',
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

const targetEnv: Record<string, unknown> = {
  type: "string",
  enum: ["DEV", "TEST", "PRD"],
  description:
    "Optional target SAP landscape environment: DEV (default), TEST (read-only), or PRD (capability-gated).",
};

const dictionaryName = text(30, "^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+$");
const fieldName = text(30, "^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+$");
const fieldsAnyOf: Record<string, unknown> = {
  anyOf: [
    listOf(30, "^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+$", 100),
    text(3100, undefined, { allowControls: true }),
  ],
};
const datasetIdSchema = text(24, "^ds_[a-f0-9]{16}$", {
  description: "Ephemeral SQLite dataset identifier returned by sap_dataset_fetch.",
});
const benchmarkIdSchema = text(24, "^bm_[a-f0-9]{16}$", {
  description: "Saved benchmark identifier returned by sap_query_benchmark.",
});
const datasetAliasSchema = text(64, "^[A-Za-z_][A-Za-z0-9_]{0,63}$", {
  description: "SQLite ATTACH alias for this dataset (e.g. hdr, itm, d1).",
});
const benchmarkTargetEnv: Record<string, unknown> = {
  type: "string",
  enum: ["DEV", "TEST", "PRD"],
  description:
    "Target SAP landscape environment for benchmarking: DEV or TEST only (PRD is strictly forbidden).",
};
const uiScalarValue: Record<string, unknown> = {
  anyOf: [
    { type: "string", minLength: 0, maxLength: 512, allowControls: true },
    { type: "number" },
    { type: "boolean" },
  ],
};
const uiFiltersSchema: Record<string, unknown> = {
  type: "array",
  minItems: 0,
  maxItems: 50,
  items: objectSchema(
    {
      field: fieldName,
      op: {
        type: "string",
        enum: [
          "eq",
          "neq",
          "contains",
          "starts_with",
          "gt",
          "gte",
          "lt",
          "lte",
          "in",
          "is_null",
          "not_null",
        ],
      },
      value: uiScalarValue,
      values: {
        type: "array",
        items: uiScalarValue,
        minItems: 0,
        maxItems: 500,
      },
    },
    ["field", "op"],
  ),
};
const uiSearchSchema: Record<string, unknown> = {
  type: "string",
  minLength: 0,
  maxLength: 256,
  description: "Case-insensitive substring search across all columns.",
};
const uiSortDirSchema: Record<string, unknown> = {
  type: "string",
  enum: ["asc", "desc"],
};

const INDEX_INFO_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    name: { type: "string" },
    dbIndex: { type: "string" },
    primary: { type: "boolean" },
    unique: { type: "boolean" },
    createdInDb: { type: "boolean" },
    fields: { type: "array", items: { type: "string" } },
  },
  required: ["name", "dbIndex", "primary", "unique", "createdInDb", "fields"],
};

const INDEX_MATCH_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    name: { type: "string" },
    dbIndex: { type: "string" },
    primary: { type: "boolean" },
    unique: { type: "boolean" },
    fields: { type: "array", items: { type: "string" } },
    matchedFields: { type: "array", items: { type: "string" } },
    missingLeadingFields: { type: "array", items: { type: "string" } },
  },
  required: [
    "name",
    "dbIndex",
    "primary",
    "unique",
    "fields",
    "matchedFields",
    "missingLeadingFields",
  ],
};

const INDEX_COVERAGE_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    status: {
      type: "string",
      enum: ["primary_key", "secondary_index", "partial_index", "full_table_scan"],
    },
    matchedIndex: INDEX_MATCH_OUTPUT_SCHEMA,
    allIndexes: { type: "array", items: INDEX_INFO_OUTPUT_SCHEMA },
    sizeCategory: { type: "integer", minimum: 0 },
    largeTable: { type: "boolean" },
    warnings: { type: "array", items: { type: "string" } },
    antiPatterns: { type: "array", items: { type: "string" } },
    recommendations: { type: "array", items: { type: "string" } },
  },
  required: [
    "status",
    "allIndexes",
    "sizeCategory",
    "largeTable",
    "warnings",
    "antiPatterns",
    "recommendations",
  ],
};

const COLUMN_SCHEMA_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    name: { type: "string" },
    sapType: { type: "string" },
    sqliteType: { type: "string", enum: ["INTEGER", "REAL", "TEXT"] },
    length: { type: "integer", minimum: 0 },
    key: { type: "boolean" },
  },
  required: ["name", "sapType", "sqliteType", "length", "key"],
};

const BENCHMARK_RESULT_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    benchmarkId: { type: "string" },
    table: { type: "string" },
    env: { type: "string", enum: ["DEV", "TEST"] },
    runs: { type: "integer", minimum: 1 },
    maxRows: { type: "integer", minimum: 1 },
    winner: { type: "string" },
    variants: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          where: { type: "string" },
          fields: { type: "array", items: { type: "string" } },
          p50Ms: { type: "number" },
          p95Ms: { type: "number" },
          minMs: { type: "number" },
          maxMs: { type: "number" },
          avgMs: { type: "number" },
          rowCount: { type: "integer", minimum: 0 },
          rfcCalls: { type: "integer", minimum: 0 },
          speedup: { type: "number" },
          indexCoverage: INDEX_COVERAGE_OUTPUT_SCHEMA,
        },
        required: [
          "name",
          "where",
          "fields",
          "p50Ms",
          "p95Ms",
          "minMs",
          "maxMs",
          "avgMs",
          "rowCount",
          "rfcCalls",
          "speedup",
          "indexCoverage",
        ],
      },
    },
    indexes: { type: "array", items: INDEX_INFO_OUTPUT_SCHEMA },
  },
  required: ["benchmarkId", "table", "env", "runs", "maxRows", "winner", "variants", "indexes"],
};

const ANY_ROW_OBJECT_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: true,
};

const PLAN_STATES = [
  "pending",
  "submitted",
  "confirmed",
  "failed",
  "unknown",
  "dismissed",
  "partial_stopped",
  "partial",
  "conflict",
  "completed",
] as const;

const BATCH_STEP_STATES = [
  "pending",
  "submitted",
  "confirmed",
  "failed",
  "failed_preflight",
  "unknown",
  "dismissed",
  "partial_stopped",
  "partial",
  "conflict",
  "completed",
  "unattempted",
] as const;

const PLAN_SCOPE_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    workspaceId: { type: "string" },
    profileId: { type: "string" },
    system: { type: "string" },
    client: { type: "string" },
  },
};

const DIFF_STATS_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    added: { type: "integer", minimum: 0 },
    deleted: { type: "integer", minimum: 0 },
    fileCount: { type: "integer", minimum: 0 },
  },
};

const RECONCILE_READ_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    name: { type: "string" },
    args: { type: "object", additionalProperties: true },
  },
  required: ["name"],
};

const OPERATION_ERROR_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    code: { type: "string" },
    message: { type: "string" },
    detail: { type: "string" },
    nextAction: { type: "string" },
    mutationMayHaveOccurred: { type: ["boolean", "null"] },
    details: { type: ["object", "null"], additionalProperties: true },
  },
};

const BATCH_PLAN_STEP_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    index: { type: "integer", minimum: 0 },
    id: { type: ["string", "null"] },
    name: { type: "string" },
    state: { type: "string", enum: [...BATCH_STEP_STATES] },
    tier: { type: "integer", minimum: 0 },
    subTier: { type: ["string", "integer"] },
    tierLabel: { type: "string" },
    target: { type: ["object", "null"], additionalProperties: true },
    transport: { type: ["string", "null"] },
    expectedEtag: { type: ["string", "null"] },
    packageName: { type: ["string", "null"] },
    syntaxMode: { type: "string" },
    dependsOn: { type: ["array", "null"], items: { type: ["string", "integer"] } },
    deferredSyntax: { type: ["object", "boolean", "null"], additionalProperties: true },
    deferredTransport: { type: "boolean" },
    transportPending: { type: "boolean" },
    resolvedTransport: { type: ["string", "null"] },
    receiptId: { type: ["string", "null"] },
    sentAt: { type: ["string", "null"] },
    updatedAt: { type: ["string", "null"] },
    diffStats: DIFF_STATS_SCHEMA,
    result: { type: "object", additionalProperties: true },
    error: OPERATION_ERROR_SCHEMA,
  },
  required: ["index", "id", "name", "state"],
};

const BATCH_PLAN_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    id: { type: "string" },
    kind: { type: "string", const: "batch" },
    name: { type: "string" },
    state: { type: "string", enum: [...PLAN_STATES] },
    batchSchemaVersion: { type: "integer" },
    summary: { type: "object", additionalProperties: true },
    scope: PLAN_SCOPE_SCHEMA,
    preflightDigest: { type: "string" },
    argsDigest: { type: "string" },
    cycleWarnings: { type: ["array", "null"], items: { type: ["array", "string"] } },
    activeStepIndex: { type: ["integer", "null"] },
    failedStepIndex: { type: ["integer", "null"] },
    uncertainStepIndex: { type: ["integer", "null"] },
    createdTransport: { type: ["string", "null"] },
    createdTask: { type: ["string", "null"] },
    deferredTransport: { type: "boolean" },
    transportPending: { type: "boolean" },
    createdAt: { type: "string" },
    updatedAt: { type: "string" },
    canPrepareRemaining: { type: "boolean" },
    steps: { type: "array", items: BATCH_PLAN_STEP_SCHEMA },
    diffStats: DIFF_STATS_SCHEMA,
    reconciliation: { type: "array", items: RECONCILE_READ_SCHEMA },
    recoveryArgsFileRequired: { type: "boolean" },
    destructiveWarning: { type: "string" },
  },
  required: [
    "id",
    "kind",
    "name",
    "state",
    "summary",
    "scope",
    "argsDigest",
    "createdAt",
    "updatedAt",
    "canPrepareRemaining",
    "steps",
  ],
};

const TRANSPORT_INSPECT_OBJECT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    pgmid: { type: "string" },
    objectType: { type: "string" },
    objectName: { type: "string" },
    lockFlag: { type: "boolean" },
    sapUri: { type: "string" },
    taskTrkorr: { type: "string" },
    description: { type: "string" },
    navigable: { type: "boolean" },
  },
  required: ["pgmid", "objectType", "objectName", "lockFlag", "sapUri", "navigable"],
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
  extra: {
    readonly title?: string;
    readonly _meta?: Record<string, unknown>;
  } = {},
): SapAdeAgentToolDefinition => ({
  name,
  description,
  inputSchema,
  outputSchema,
  annotations: {
    readOnlyHint,
    destructiveHint: false,
    ...(extra.title === undefined ? {} : { title: extra.title }),
  },
  ...(extra._meta === undefined ? {} : { _meta: extra._meta }),
});

/**
 * Baseline 47 SAP agent tool definitions used for MCP role-profile classification.
 * Runtime MCP `tools/list` (including per-tool `outputSchema`) comes dynamically from the Go sidecar (`sap-ade-sidecar host`).
 */
export const SAP_ADE_AGENT_TOOLS: ReadonlyArray<SapAdeAgentToolDefinition> = [
  tool("sap_task_context", "Read the current worktree, SAP profile and linked transports."),
  tool(
    "sap_search",
    "Search the bound SAP repository by name or mask.",
    objectSchema({ query: text(60), type: text(4, "^[A-Z0-9]{4}$"), targetEnv }, ["query"]),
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
        targetEnv,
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
        targetEnv,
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
    objectSchema({ ...operation, targetEnv }, ["name"]),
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
    objectSchema({ name: text(30, "^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+$"), targetEnv }, ["name"]),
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
        targetEnv,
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
        targetEnv,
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
        targetEnv,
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
        targetEnv,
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
        targetEnv,
      },
      ["name"],
    ),
  ),
  tool(
    "sap_class_overview",
    "Read a full class or interface overview including parameter descriptions.",
    objectSchema({ name: text(30, "^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+$"), targetEnv }, ["name"]),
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
        targetEnv,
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
      targetEnv,
    }),
    true,
  ),
  tool(
    "sap_ui_confirm_publish_batch",
    "Confirm and execute a pending SAP publish batch from the interactive MCP App widget (ADR-0003 human-in-the-loop gate).",
    objectSchema(
      {
        id: text(64, "^[a-f0-9]{64}$"),
        reviewDigest: text(64, "^[a-f0-9]{64}$", {
          description: "Canonical 64-hex reviewDigest bound to the pending batch plan.",
        }),
        confirmationToken: text(64, "^[a-f0-9]{64}$", {
          description:
            "One-time 64-hex approval token issued exclusively to the MCP App widget via _meta.ui.",
        }),
        confirmed: {
          type: "boolean",
          description: "Must be true to confirm execution of the pending SAP publish batch.",
        },
      },
      ["id", "reviewDigest", "confirmationToken", "confirmed"],
    ),
    false,
    wrapSapAdeToolOutputSchema(BATCH_PLAN_OUTPUT_SCHEMA),
    {
      title: "Подтвердить публикацию батча SAP",
      _meta: { ui: { visibility: ["app"] } },
    },
  ),
  tool(
    "sap_ui_dismiss_publish_batch",
    "Dismiss a pending SAP publish batch from the interactive MCP App widget.",
    objectSchema(
      {
        id: text(64, "^[a-f0-9]{64}$"),
        confirmationToken: text(64, "^[a-f0-9]{64}$", {
          description:
            "One-time 64-hex approval token issued exclusively to the MCP App widget via _meta.ui.",
        }),
      },
      ["id", "confirmationToken"],
    ),
    false,
    wrapSapAdeToolOutputSchema(BATCH_PLAN_OUTPUT_SCHEMA),
    {
      title: "Отклонить батч публикации SAP",
      _meta: { ui: { visibility: ["app"] } },
    },
  ),
  tool(
    "sap_search_transports",
    "Search own and foreign SAP CTS transport requests by number, owner, status, type, description query, or Jira key.",
    objectSchema({
      trkorr: text(20, "^[A-Za-z0-9]{1,20}$", {
        description: "Exact or partial CTS transport request number.",
      }),
      trkorrs: listOf(20, "^[A-Za-z0-9]{1,20}$", 50),
      owner: text(40, "^(?:\\*|@?me|[A-Za-z0-9_.@/-]{1,40})$", {
        description:
          "Owner filter: '*' for all users, 'me'/'@me' for current user, or a specific SAP username.",
      }),
      status: {
        type: "string",
        enum: ["modifiable", "released", "all", "D", "R", "open", "closed"],
      },
      type: {
        type: "string",
        enum: ["workbench", "customizing", "transport_of_copies", "all", "K", "W", "T"],
      },
      query: text(120, "^[^\\x00-\\x1f\\x7f]*$", {
        description: "Text filter across transport number, description, owner, and target system.",
      }),
      jiraKey: text(40, "^[^\\x00-\\x1f\\x7f]*$", {
        description: "Filter by Jira issue key in transport description (e.g. PROJ-123).",
      }),
      includeCopyTransports: {
        type: "boolean",
        description: "Include Transport of Copies (type T / COPY) requests in results.",
      },
      targetEnv,
      limit: integer(1, 100),
      cursor: text(20, "^[0-9]+$"),
      sort: { type: "string", enum: ["asc", "desc"] },
    }),
    true,
    wrapSapAdeToolOutputSchema({
      type: "object",
      properties: {
        viewer: { type: "string" },
        env: { type: "string", enum: ["DEV", "TEST", "PRD"] },
        total: { type: "integer", minimum: 0 },
        nextCursor: { type: ["string", "null"] },
        truncated: { type: "boolean" },
        degraded: { type: "boolean" },
        warnings: { type: "array", items: { type: "string" } },
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              trkorr: { type: "string" },
              description: { type: "string" },
              owner: { type: "string" },
              status: { type: "string" },
              statusCode: { type: "string" },
              type: { type: "string" },
              requestType: { type: "string" },
              requestTypeLabel: { type: "string" },
              targetSystem: { type: "string" },
              createdAt: { type: "string" },
              changedAt: { type: "string" },
              isOwn: { type: "boolean" },
              hasOwnTask: { type: "boolean" },
              taskCount: { type: "integer", minimum: 0 },
              objectCount: { type: "integer", minimum: 0 },
            },
            required: [
              "trkorr",
              "description",
              "owner",
              "status",
              "statusCode",
              "type",
              "requestType",
              "requestTypeLabel",
              "isOwn",
              "hasOwnTask",
              "taskCount",
              "objectCount",
            ],
          },
        },
      },
      required: ["viewer", "env", "items", "total", "nextCursor", "truncated"],
    }),
  ),
  tool(
    "sap_inspect_transport",
    "Inspect any SAP CTS transport request (own or foreign): metadata, task tree with nested objects, flat navigable object list with sapUri and lockFlag, and STMS DEV/TEST/PRD route.",
    objectSchema(
      {
        trkorr: text(20, "^[A-Za-z0-9]+$"),
        targetEnv,
        refresh: {
          type: "boolean",
          description: "Bypass STMS import history cache and fetch fresh status.",
        },
        maxObjects: integer(1, 2000),
      },
      ["trkorr"],
    ),
    true,
    wrapSapAdeToolOutputSchema({
      type: "object",
      properties: {
        viewer: { type: "string" },
        env: { type: "string", enum: ["DEV", "TEST", "PRD"] },
        writable: { type: "boolean" },
        trkorr: { type: "string" },
        description: { type: "string" },
        owner: { type: "string" },
        status: { type: "string" },
        statusCode: { type: "string" },
        type: { type: "string" },
        requestType: { type: "string" },
        requestTypeLabel: { type: "string" },
        targetSystem: { type: "string" },
        createdAt: { type: "string" },
        changedAt: { type: "string" },
        isOwn: { type: "boolean" },
        objectCount: { type: "integer", minimum: 0 },
        objectsTruncated: { type: "boolean" },
        degraded: { type: "boolean" },
        warnings: { type: "array", items: { type: "string" } },
        tasks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              trkorr: { type: "string" },
              owner: { type: "string" },
              status: { type: "string" },
              statusCode: { type: "string" },
              description: { type: "string" },
              isOwn: { type: "boolean" },
              objectCount: { type: "integer", minimum: 0 },
              objects: { type: "array", items: TRANSPORT_INSPECT_OBJECT_SCHEMA },
            },
            required: [
              "trkorr",
              "owner",
              "status",
              "statusCode",
              "isOwn",
              "objectCount",
              "objects",
            ],
          },
        },
        objects: { type: "array", items: TRANSPORT_INSPECT_OBJECT_SCHEMA },
        route: {
          type: "array",
          items: {
            type: "object",
            properties: {
              env: { type: "string", enum: ["DEV", "TEST", "PRD"] },
              state: { type: "string", enum: ["ok", "warning", "error", "pending"] },
              rc: { type: ["integer", "null"] },
              importedAt: { type: ["string", "null"] },
              system: { type: "string" },
              available: { type: "boolean" },
              capabilityBlocked: { type: "boolean" },
              note: { type: "string" },
            },
            required: [
              "env",
              "state",
              "rc",
              "importedAt",
              "system",
              "available",
              "capabilityBlocked",
            ],
          },
        },
        importHistory: { type: ["object", "null"] },
      },
      required: [
        "viewer",
        "env",
        "writable",
        "trkorr",
        "description",
        "owner",
        "status",
        "statusCode",
        "type",
        "requestType",
        "requestTypeLabel",
        "isOwn",
        "tasks",
        "objects",
        "objectCount",
        "objectsTruncated",
        "route",
      ],
    }),
  ),
  tool(
    "sap_atc_variants",
    "List available SAP ATC / Code Inspector check variants on the target landscape environment.",
    objectSchema({ targetEnv }),
    true,
    wrapSapAdeToolOutputSchema({
      type: "object",
      properties: {
        env: { type: "string", enum: ["DEV", "TEST", "PRD"] },
        system: { type: "string" },
        client: { type: "string" },
        defaultVariant: { type: "string" },
        count: { type: "integer", minimum: 0 },
        variants: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              description: { type: "string" },
              isDefault: { type: "boolean" },
              owner: { type: "string" },
              global: { type: "boolean" },
            },
            required: ["name", "isDefault"],
          },
        },
      },
      required: ["env", "system", "client", "defaultVariant", "variants", "count"],
    }),
  ),
  tool(
    "sap_atc_check",
    "Run a read-only SAP ATC / Code Inspector check for a single repository object (objectType + objectName), a package (package), or a CTS transport (trkorr), with optional variant and P1/P2/P3 priority filtering.",
    objectSchema({
      objectType: text(20, "^[A-Za-z_]+$", {
        description:
          "Repository object type (e.g. CLAS, INTF, PROG, INCL, FUGR, FUNC, TABL, CLASS, REPORT). Required together with objectName for object scope.",
      }),
      objectName: text(40, "^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+$", {
        description: "Repository object name. Required together with objectType for object scope.",
      }),
      package: text(30, "^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+$", {
        description: "SAP package (DEVCLASS) name for package-scoped ATC check.",
      }),
      trkorr: text(20, "^[A-Za-z0-9]+$", {
        description: "CTS transport request or task number for transport-scoped ATC check.",
      }),
      checkVariant: text(60, "^[^\\x00-\\x1f\\x7f]+$", {
        description:
          "Optional ATC check variant name. Defaults to architecture/profile defaultCheckVariant or SAP system default.",
      }),
      priorities: {
        type: "array",
        description: "Optional priority filter list (subset of P1, P2, P3).",
        items: { type: "string", enum: ["P1", "P2", "P3"] },
        minItems: 1,
        maxItems: 3,
      },
      maxPriority: {
        anyOf: [integer(1, 3), { type: "string", enum: ["P1", "P2", "P3"] }],
      },
      targetEnv,
    }),
    true,
    wrapSapAdeToolOutputSchema({
      type: "object",
      properties: {
        summary: {
          type: "object",
          properties: {
            p1: { type: "integer", minimum: 0 },
            p2: { type: "integer", minimum: 0 },
            p3: { type: "integer", minimum: 0 },
            total: { type: "integer", minimum: 0 },
          },
          required: ["p1", "p2", "p3", "total"],
        },
        variant: { type: "string" },
        scope: {
          type: "object",
          properties: {
            kind: { type: "string", enum: ["object", "package", "transport"] },
            objectType: { type: "string" },
            objectName: { type: "string" },
            package: { type: "string" },
            trkorr: { type: "string" },
          },
          required: ["kind"],
        },
        env: { type: "string", enum: ["DEV", "TEST", "PRD"] },
        system: { type: "string" },
        client: { type: "string" },
        findings: {
          type: "array",
          items: {
            type: "object",
            properties: {
              priority: { type: "string", enum: ["P1", "P2", "P3"] },
              checkTitle: { type: "string" },
              message: { type: "string" },
              objectType: { type: "string" },
              objectName: { type: "string" },
              include: { type: "string" },
              line: { type: "integer", minimum: 0 },
              column: { type: "integer", minimum: 0 },
              sapUri: { type: "string" },
              pragma: { type: "string" },
              pseudoComment: { type: "string" },
              suppressible: { type: "boolean" },
            },
            required: [
              "priority",
              "checkTitle",
              "message",
              "objectType",
              "objectName",
              "line",
              "column",
              "sapUri",
              "suppressible",
            ],
          },
        },
      },
      required: ["summary", "variant", "scope", "env", "findings"],
    }),
  ),
  tool(
    "sap_change_package",
    "Validate and propose moving an SAP repository object to another package (DEV-only). Pass dryRun: true for a read-only transfer preview; by default creates a developer-confirmed sap_move_object_package plan in SAP Worktree → Публикация without writing directly to SAP.",
    objectSchema(
      {
        objectType: text(20, "^[A-Za-z0-9_]+$", {
          description:
            "R3TR object type (CLAS, INTF, PROG, INCL, FUGR, TABL, STRU, DTEL, DOMA, TTYP, VIEW, ENQU, SHLP, MSAG, etc.). FUNC is rejected (move via FUGR).",
        }),
        objectName: text(40, "^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$<>=]+$"),
        targetPackage: text(30, "^(?:\\$[A-Za-z0-9_]{1,29}|(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+)$", {
          description: "Target SAP package (DEVCLASS), e.g. ZTAKT_ORDERS or $TMP.",
        }),
        transport: text(20, "^[A-Za-z0-9]+$"),
        dryRun: {
          type: "boolean",
          description:
            "Preview preflight checks, diff, locks, CTS and envPolicy decision without creating an approval plan or writing to SAP.",
        },
        targetEnv,
      },
      ["objectType", "objectName", "targetPackage"],
    ),
    false,
    wrapSapAdeToolOutputSchema({
      type: "object",
      properties: {
        status: { type: "string", enum: ["preview", "pending_approval"] },
        dryRun: { type: "boolean" },
        env: { type: "string", enum: ["DEV"] },
        id: { type: "string" },
        planId: { type: "string" },
        reviewDigest: { type: "string" },
        objectType: { type: "string" },
        objectName: { type: "string" },
        oldPackage: { type: "string" },
        newPackage: { type: "string" },
        transport: { type: ["string", "null"] },
        preview: {
          type: "object",
          properties: {
            objectType: { type: "string" },
            objectName: { type: "string" },
            oldPackage: { type: "string" },
            newPackage: { type: "string" },
            oldIsLocal: { type: "boolean" },
            newIsLocal: { type: "boolean" },
            oldTransportLayer: { type: "string" },
            newTransportLayer: { type: "string" },
            requiresTransport: { type: "boolean" },
            transport: { type: ["string", "null"] },
            allowed: { type: "boolean" },
            reason: { type: "string" },
            locks: { type: ["object", "null"], additionalProperties: true },
            occupancy: { type: ["object", "null"], additionalProperties: true },
            warnings: { type: "array", items: { type: "string" } },
          },
          required: [
            "objectType",
            "objectName",
            "oldPackage",
            "newPackage",
            "oldIsLocal",
            "newIsLocal",
            "requiresTransport",
            "allowed",
          ],
        },
        nextStep: { type: "string" },
        warnings: { type: "array", items: { type: "string" } },
      },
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
    }),
  ),
  tool(
    "sap_dataset_fetch",
    "Fetch SAP table rows into an ephemeral local SQLite dataset with pre-flight DDIC/index analysis (DD03L/DD12L/DD17S/DD09L), DEV/TEST/PRD full-scan guardrails, automatic vertical splitting (>512B), IN-list auto-chunking, and PK keyset pagination. Returns a compact (<=8 KiB) datasetId passport with schema, indexCoverage, and sample rows.",
    objectSchema(
      {
        table: dictionaryName,
        fields: fieldsAnyOf,
        where: {
          type: "string",
          minLength: 0,
          maxLength: 65536,
          pattern: "^[^\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]*$",
          allowControls: true,
          description:
            "SAP Open SQL WHERE clause. Inline FIELD IN (...) lists are automatically chunked to satisfy RFC_READ_TABLE 72-char OPTIONS and 2048-char WHERE limits.",
        },
        inFilter: {
          ...objectSchema(
            {
              field: fieldName,
              values: {
                type: "array",
                items: { type: "string", minLength: 0, maxLength: 70 },
                minItems: 1,
                maxItems: 5000,
              },
            },
            ["field", "values"],
          ),
          description:
            "Optional structured IN-list filter automatically chunked across RFC_READ_TABLE calls.",
        },
        maxRows: integer(1, 50_000),
        targetEnv,
        refreshIndexMetadata: {
          type: "boolean",
          description:
            "Bypass the 24-hour cached DDIC index metadata and reload DD03L/DD12L/DD17S/DD09L from SAP.",
        },
      },
      ["table"],
    ),
    true,
    wrapSapAdeToolOutputSchema({
      type: "object",
      properties: {
        datasetId: { type: "string" },
        table: { type: "string" },
        env: { type: "string", enum: ["DEV", "TEST", "PRD"] },
        columns: { type: "array", items: COLUMN_SCHEMA_OUTPUT_SCHEMA },
        rowCount: { type: "integer", minimum: 0 },
        truncated: { type: "boolean" },
        rfcCalls: { type: "integer", minimum: 0 },
        elapsedMs: { type: "integer", minimum: 0 },
        verticalChunks: { type: "integer", minimum: 1 },
        inChunks: { type: "integer", minimum: 1 },
        indexCoverage: INDEX_COVERAGE_OUTPUT_SCHEMA,
        sampleRows: { type: "array", items: ANY_ROW_OBJECT_SCHEMA },
        warnings: { type: "array", items: { type: "string" } },
      },
      required: [
        "datasetId",
        "table",
        "env",
        "columns",
        "rowCount",
        "truncated",
        "rfcCalls",
        "elapsedMs",
        "verticalChunks",
        "inChunks",
        "indexCoverage",
        "sampleRows",
        "warnings",
      ],
    }),
    {
      _meta: {
        ui: {
          resourceUri: "ui://sap-ade/data-explorer",
          visibility: ["model", "app"],
        },
      },
    },
  ),
  tool(
    "sap_dataset_query",
    "Run a strictly read-only SQLite SQL query (SELECT or WITH ... SELECT) over one local datasetId or JOIN multiple datasets via datasets[]. Executes locally with 0 SAP RFC calls.",
    objectSchema(
      {
        datasetId: datasetIdSchema,
        datasets: {
          type: "array",
          description:
            "Optional list of {alias, datasetId} entries attached read-only for multi-table SQL JOINs.",
          minItems: 1,
          maxItems: 10,
          items: objectSchema(
            {
              alias: datasetAliasSchema,
              datasetId: datasetIdSchema,
            },
            ["alias", "datasetId"],
          ),
        },
        sql: text(16384, undefined, {
          allowControls: true,
          description:
            "Single read-only SQLite SELECT or WITH ... SELECT statement. Query the SAP table name or the convenience view `data`.",
        }),
        limit: integer(1, 500),
      },
      ["sql"],
    ),
    true,
    wrapSapAdeToolOutputSchema({
      type: "object",
      properties: {
        datasetIds: { type: "array", items: { type: "string" } },
        columns: { type: "array", items: { type: "string" } },
        rows: { type: "array", items: ANY_ROW_OBJECT_SCHEMA },
        rowCount: { type: "integer", minimum: 0 },
        truncated: { type: "boolean" },
        elapsedMs: { type: "integer", minimum: 0 },
      },
      required: ["datasetIds", "columns", "rows", "rowCount", "truncated", "elapsedMs"],
    }),
    {
      _meta: {
        ui: {
          visibility: ["model", "app"],
        },
      },
    },
  ),
  tool(
    "sap_query_benchmark",
    "Benchmark 2 to 5 SAP WHERE/projection variants on DEV or TEST (strictly forbidden on PRD) with pre-flight index coverage analysis, multi-run p50/p95 wall-clock latency, speedup vs baseline, and winner selection.",
    objectSchema(
      {
        table: dictionaryName,
        variants: {
          type: "array",
          description: "2 to 5 query variants to compare; variant[0] is the speedup baseline.",
          minItems: 2,
          maxItems: 5,
          items: objectSchema(
            {
              name: text(80, undefined, { description: "Short label for this variant." }),
              where: {
                type: "string",
                minLength: 0,
                maxLength: 2048,
                pattern: "^[^\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]*$",
                allowControls: true,
              },
              fields: fieldsAnyOf,
            },
            ["name", "where"],
          ),
        },
        maxRows: integer(1, 500),
        runs: integer(1, 5),
        targetEnv: benchmarkTargetEnv,
        refreshIndexMetadata: {
          type: "boolean",
          description:
            "Bypass the 24-hour cached DDIC index metadata before running the benchmark.",
        },
      },
      ["table", "variants"],
    ),
    true,
    wrapSapAdeToolOutputSchema(BENCHMARK_RESULT_OUTPUT_SCHEMA),
    {
      _meta: {
        ui: {
          resourceUri: "ui://sap-ade/benchmark",
          visibility: ["model", "app"],
        },
      },
    },
  ),
  tool(
    "sap_ui_dataset_page",
    "Read a filtered, sorted, paginated slice of rows from a local SQLite dataset for the interactive SAP Data Explorer widget (app-only, read-only, 0 LLM tokens).",
    objectSchema(
      {
        datasetId: datasetIdSchema,
        offset: integer(0, 1_000_000),
        limit: integer(1, 500),
        sortBy: fieldName,
        sortDir: uiSortDirSchema,
        filters: uiFiltersSchema,
        search: uiSearchSchema,
      },
      ["datasetId"],
    ),
    true,
    wrapSapAdeToolOutputSchema({
      type: "object",
      properties: {
        datasetId: { type: "string" },
        table: { type: "string" },
        env: { type: "string", enum: ["DEV", "TEST", "PRD"] },
        columns: { type: "array", items: COLUMN_SCHEMA_OUTPUT_SCHEMA },
        rows: { type: "array", items: ANY_ROW_OBJECT_SCHEMA },
        offset: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1 },
        totalRows: { type: "integer", minimum: 0 },
        totalFiltered: { type: "integer", minimum: 0 },
        elapsedMs: { type: "integer", minimum: 0 },
      },
      required: [
        "datasetId",
        "table",
        "env",
        "columns",
        "rows",
        "offset",
        "limit",
        "totalRows",
        "totalFiltered",
        "elapsedMs",
      ],
    }),
    {
      title: "Страница локального датасета SAP",
      _meta: { ui: { visibility: ["app"] } },
    },
  ),
  tool(
    "sap_ui_dataset_aggregate",
    "Compute grouped aggregations (count, count_distinct, sum, avg, min, max) over a local SQLite dataset for the interactive SAP Data Explorer widget (app-only, read-only, 0 LLM tokens).",
    objectSchema(
      {
        datasetId: datasetIdSchema,
        groupBy: {
          type: "array",
          items: fieldName,
          minItems: 0,
          maxItems: 10,
        },
        metrics: {
          type: "array",
          minItems: 1,
          maxItems: 10,
          items: objectSchema(
            {
              field: fieldName,
              op: {
                type: "string",
                enum: ["count", "count_distinct", "sum", "avg", "min", "max"],
              },
              alias: text(64, "^[A-Za-z_][A-Za-z0-9_]{0,63}$"),
            },
            ["op"],
          ),
        },
        filters: uiFiltersSchema,
        search: uiSearchSchema,
        sortBy: text(64, "^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+$"),
        sortDir: uiSortDirSchema,
        limit: integer(1, 500),
      },
      ["datasetId", "metrics"],
    ),
    true,
    wrapSapAdeToolOutputSchema({
      type: "object",
      properties: {
        datasetId: { type: "string" },
        groupBy: { type: "array", items: { type: "string" } },
        columns: { type: "array", items: { type: "string" } },
        groups: { type: "array", items: ANY_ROW_OBJECT_SCHEMA },
        totalGroups: { type: "integer", minimum: 0 },
        truncated: { type: "boolean" },
        elapsedMs: { type: "integer", minimum: 0 },
      },
      required: [
        "datasetId",
        "groupBy",
        "columns",
        "groups",
        "totalGroups",
        "truncated",
        "elapsedMs",
      ],
    }),
    {
      title: "Агрегация локального датасета SAP",
      _meta: { ui: { visibility: ["app"] } },
    },
  ),
  tool(
    "sap_ui_dataset_export",
    "Export filtered and sorted rows from a local SQLite dataset as base64-encoded CSV, TSV, or JSON up to 25 MiB for the interactive SAP Data Explorer widget (app-only, read-only, 0 LLM tokens).",
    objectSchema(
      {
        datasetId: datasetIdSchema,
        format: { type: "string", enum: ["csv", "tsv", "json"] },
        filters: uiFiltersSchema,
        search: uiSearchSchema,
        sortBy: fieldName,
        sortDir: uiSortDirSchema,
        maxBytes: integer(1024, 26_214_400),
      },
      ["datasetId", "format"],
    ),
    true,
    wrapSapAdeToolOutputSchema({
      type: "object",
      properties: {
        datasetId: { type: "string" },
        format: { type: "string", enum: ["csv", "tsv", "json"] },
        filename: { type: "string" },
        mimeType: { type: "string" },
        contentBase64: { type: "string" },
        byteSize: { type: "integer", minimum: 0 },
        rowCount: { type: "integer", minimum: 0 },
        totalFiltered: { type: "integer", minimum: 0 },
        truncated: { type: "boolean" },
        elapsedMs: { type: "integer", minimum: 0 },
      },
      required: [
        "datasetId",
        "format",
        "filename",
        "mimeType",
        "contentBase64",
        "byteSize",
        "rowCount",
        "totalFiltered",
        "truncated",
        "elapsedMs",
      ],
    }),
    {
      title: "Экспорт локального датасета SAP",
      _meta: { ui: { visibility: ["app"] } },
    },
  ),
  tool(
    "sap_ui_benchmark_rerun",
    "Re-run a previously saved DEV/TEST SAP query benchmark by benchmarkId from the interactive SAP Query Benchmark widget (app-only, read-only, strictly non-PRD).",
    objectSchema(
      {
        benchmarkId: benchmarkIdSchema,
        runs: integer(1, 5),
      },
      ["benchmarkId"],
    ),
    true,
    wrapSapAdeToolOutputSchema(BENCHMARK_RESULT_OUTPUT_SCHEMA),
    {
      title: "Перезапустить бенчмарк SAP",
      _meta: { ui: { visibility: ["app"] } },
    },
  ),
  tool(
    "sap_report_bug",
    "Report a sanitized bug in Takt / SAP ADE to GitLab via local glab CLI (respects off / consent / auto mode).",
    objectSchema(
      {
        title: text(200),
        summary: text(2000, undefined, { allowControls: true }),
        stepsToReproduce: text(4000, undefined, { allowControls: true }),
        expected: text(2000, undefined, { allowControls: true }),
        actual: text(2000, undefined, { allowControls: true }),
        severity: {
          type: "string",
          enum: ["low", "medium", "high", "critical"],
        },
        component: {
          type: "string",
          enum: ["ui", "sidecar", "mcp", "publish", "ddic", "other"],
        },
        errorDetails: text(4000, undefined, { allowControls: true }),
      },
      ["title", "summary", "stepsToReproduce", "expected", "actual", "severity", "component"],
    ),
    true,
  ),
  // SAP Pull Request v1.3.0 tools (ADR-0003: sap_pr_merge is intentionally absent — human-only UI/RPC)
  tool(
    "sap_pr_commit",
    "Commit local ABAP/DDIC changes or catalog steps to an open SAP Pull Request (or open a new / stacked SAP PR) for human review. Never merges into SAP.",
    objectSchema(
      {
        commitTitle: text(200, undefined, {
          description: "Concise commit title summarizing this iteration.",
        }),
        commitBody: text(4000, undefined, {
          allowControls: true,
          description: "Optional detailed commit body explaining what changed and why.",
        }),
        prTitle: text(200, undefined, {
          description: "Optional SAP PR title (used when creating a new PR or updating title).",
        }),
        prBody: text(8000, undefined, {
          allowControls: true,
          description: "Optional SAP PR description in Markdown.",
        }),
        prNumber: integer(1, 1_000_000),
        createNew: {
          type: "boolean",
          description: "Create a brand-new SAP PR instead of appending a commit to the open PR.",
        },
        dependsOn: integer(1, 1_000_000),
        steps: {
          type: "array",
          minItems: 1,
          maxItems: 25,
          items: { type: "object" },
        },
        paths: listOf(512, undefined, 50),
        transport: prTransport,
        createTransport,
        dryRun: { type: "boolean" },
      },
      ["commitTitle"],
    ),
    false,
    wrapSapAdeToolOutputSchema({
      properties: {
        prId: { type: "string" },
        prNumber: { type: "integer", minimum: 1 },
        commitOid: { type: "string" },
        state: { type: "string" },
        created: { type: "boolean" },
        dryRun: { type: "boolean" },
      },
    }),
  ),
  tool(
    "sap_pr_status",
    "Inspect SAP Pull Requests, commits, checks, review threads, and active background jobs for the bound worktree.",
    objectSchema({
      prNumber: integer(1, 1_000_000),
      includeClosed: { type: "boolean" },
      includeJobs: { type: "boolean" },
    }),
    true,
    wrapSapAdeToolOutputSchema({
      properties: {
        prs: { type: "array", items: { type: "object" } },
        pr: { type: "object" },
        jobs: { type: "array", items: { type: "object" } },
      },
    }),
  ),
  tool(
    "sap_pr_update",
    "Update metadata on an open SAP Pull Request (title, body, draft flag, transport, or stack parent dependency).",
    objectSchema(
      {
        prNumber: integer(1, 1_000_000),
        prTitle: text(200),
        prBody: text(8000, undefined, { allowControls: true }),
        isDraft: { type: "boolean" },
        transport: {
          anyOf: [prTransport, { type: "null" }],
        },
        dependsOn: {
          anyOf: [integer(1, 1_000_000), { type: "null" }],
        },
      },
      ["prNumber"],
    ),
    false,
    wrapSapAdeToolOutputSchema({
      properties: {
        pr: { type: "object" },
      },
    }),
  ),
  tool(
    "sap_pr_reply",
    "Reply to an inline review thread on an SAP Pull Request, optionally referencing a fix commitOid and resolving the thread.",
    objectSchema(
      {
        prNumber: integer(1, 1_000_000),
        threadId: text(128),
        body: text(4000, undefined, { allowControls: true }),
        resolve: { type: "boolean" },
        commitOid: text(128),
      },
      ["prNumber", "threadId", "body"],
    ),
    false,
    wrapSapAdeToolOutputSchema({
      properties: {
        thread: { type: "object" },
        comment: { type: "object" },
      },
    }),
  ),
  tool(
    "sap_pr_close",
    "Close an open SAP Pull Request without merging it into SAP.",
    objectSchema(
      {
        prNumber: integer(1, 1_000_000),
        reason: text(1000, undefined, { allowControls: true }),
      },
      ["prNumber"],
    ),
    false,
    wrapSapAdeToolOutputSchema({
      properties: {
        pr: { type: "object" },
      },
    }),
  ),
];

const ALWAYS_READ_ONLY_SAFE_TOOLS: ReadonlySet<string> = new Set(["sap_report_bug"]);

const isReadOnlyTool = (entry: SapAdeAgentToolDefinition): boolean =>
  ALWAYS_READ_ONLY_SAFE_TOOLS.has(entry.name) ||
  (typeof entry.annotations === "object" &&
    entry.annotations !== null &&
    (entry.annotations as { readonly readOnlyHint?: unknown }).readOnlyHint === true);

/**
 * Dynamic MCP passthrough tool annotations; kept separate from the 41 static baseline tools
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
    "sap_report_bug",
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
    "sap_search_transports",
    "sap_inspect_transport",
    "sap_atc_variants",
    "sap_atc_check",
    "sap_dataset_fetch",
    "sap_dataset_query",
    "sap_query_benchmark",
    "sap_ui_dataset_page",
    "sap_ui_dataset_aggregate",
    "sap_ui_dataset_export",
    "sap_ui_benchmark_rerun",
    "sap_report_bug",
    "sap_pr_commit",
    "sap_pr_status",
    "sap_pr_update",
    "sap_pr_reply",
    "sap_pr_close",
    ...SAP_ADE_PASSTHROUGH_TOOLS,
  ]),
  "cts-ops": new Set([
    "sap_task_context",
    "sap_search",
    "sap_bind_transport",
    "sap_request_transport",
    "sap_transport_status",
    "sap_search_transports",
    "sap_inspect_transport",
    "sap_review_status",
    "sap_operations_catalog",
    "sap_operation_read",
    "sap_operation_propose",
    "sap_operation_status",
    "sap_table_definition",
    "sap_propose_publish_batch",
    "sap_change_package",
    "sap_ui_confirm_publish_batch",
    "sap_ui_dismiss_publish_batch",
    "sap_atc_variants",
    "sap_atc_check",
    "sap_system_info",
    "sap_transport_import_history",
    "sap_get_object_versions",
    "sap_get_object_diff",
    "sap_report_bug",
    "sap_pr_status",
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

/** ADR-0003: Human-only operations that must never be exposed to or callable by MCP agents. */
export const SAP_ADE_FORBIDDEN_AGENT_TOOLS: ReadonlySet<string> = new Set(["sap_pr_merge"]);

export const isSapAdeForbiddenAgentTool = (toolName: string): boolean =>
  SAP_ADE_FORBIDDEN_AGENT_TOOLS.has(toolName);

export const isSapAdeToolAllowedInProfile = (
  toolName: string,
  profile: SapAdeMcpRoleProfile = DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
): boolean => {
  if (isSapAdeForbiddenAgentTool(toolName)) return false;
  if (profile === "full") return true;
  return SAP_ADE_MCP_ROLE_PROFILE_TOOLS[profile].has(toolName);
};

export const filterSapAdeAgentTools = <T extends { readonly name: string }>(
  tools: ReadonlyArray<T>,
  profile: SapAdeMcpRoleProfile = DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
): ReadonlyArray<T> => {
  const safeTools = tools.filter((entry) => !isSapAdeForbiddenAgentTool(entry.name));
  if (profile === "full") return safeTools;
  const allowed = SAP_ADE_MCP_ROLE_PROFILE_TOOLS[profile];
  return safeTools.filter((entry) => allowed.has(entry.name));
};

export const filterSapAdeAgentToolsForCatalog = <T extends SapAdeAgentToolDefinition>(
  tools: ReadonlyArray<T>,
  profile: SapAdeMcpRoleProfile = DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
): ReadonlyArray<T> => {
  const safeTools = tools.filter((entry) => !isSapAdeForbiddenAgentTool(entry.name));
  if (profile === "full") return safeTools;
  if (profile === "read-only") return safeTools.filter(isReadOnlyTool);
  const allowed = SAP_ADE_MCP_ROLE_PROFILE_TOOLS[profile];
  return safeTools.filter((entry) => allowed.has(entry.name));
};

export const isSapAdeToolAllowedInCatalog = (
  toolName: string,
  tools: ReadonlyArray<SapAdeAgentToolDefinition>,
  profile: SapAdeMcpRoleProfile = DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
): boolean => {
  if (isSapAdeForbiddenAgentTool(toolName)) return false;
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
