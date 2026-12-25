import type { SapAdeAgentToolDefinition, SapAdeMcpRoleProfile } from "@sap-ade/core";
import {
  SAP_ADE_MCP_TOOLS_CONTRACT,
  type SapAdeMcpToolsContractTool,
} from "@sap-ade/core/mcp-tools-contract";

export type { SapAdeMcpRoleProfile };

export const DEFAULT_SAP_ADE_MCP_ROLE_PROFILE: SapAdeMcpRoleProfile = "full";

export const SAP_ADE_MCP_ROLE_PROFILES = [
  "full",
  "read-only",
  "abap-author",
  "cts-ops",
] as const satisfies ReadonlyArray<SapAdeMcpRoleProfile>;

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

// The sidecar also serves legacy clients. The Takt MCP surface only exposes native SAP PRs.
const LEGACY_FORBIDDEN_AGENT_TOOLS = [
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

export const SAP_ADE_FORBIDDEN_AGENT_TOOLS: ReadonlySet<string> = new Set([
  ...SAP_ADE_MCP_TOOLS_CONTRACT.forbiddenForAgent,
  ...LEGACY_FORBIDDEN_AGENT_TOOLS,
]);

const ALLOWED_CONTRACT_TOOLS: ReadonlyArray<SapAdeMcpToolsContractTool> =
  SAP_ADE_MCP_TOOLS_CONTRACT.tools.filter(
    (entry) => !SAP_ADE_FORBIDDEN_AGENT_TOOLS.has(entry.name),
  );

const toAgentToolDefinition = (entry: SapAdeMcpToolsContractTool): SapAdeAgentToolDefinition => ({
  name: entry.name,
  description: entry.description,
  inputSchema: entry.inputSchema,
  outputSchema: wrapSapAdeToolOutputSchema(),
  annotations: entry.annotations,
  ...(entry.taskSupport === undefined ? {} : { execution: { taskSupport: entry.taskSupport } }),
  ...(entry.meta === undefined ? {} : { _meta: entry.meta }),
});

export const SAP_ADE_AGENT_TOOLS: ReadonlyArray<SapAdeAgentToolDefinition> = Object.freeze(
  ALLOWED_CONTRACT_TOOLS.filter((entry) => entry.source !== "passthrough").map(
    toAgentToolDefinition,
  ),
);

const ALWAYS_READ_ONLY_SAFE_TOOLS: ReadonlySet<string> = new Set(["sap_report_bug"]);

const isReadOnlyTool = (entry: SapAdeAgentToolDefinition): boolean =>
  ALWAYS_READ_ONLY_SAFE_TOOLS.has(entry.name) ||
  (typeof entry.annotations === "object" &&
    entry.annotations !== null &&
    (entry.annotations as { readonly readOnlyHint?: unknown }).readOnlyHint === true);

export const SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS: Readonly<
  Record<string, { readonly readOnlyHint: boolean; readonly destructiveHint: boolean }>
> = Object.freeze(
  Object.fromEntries(
    ALLOWED_CONTRACT_TOOLS.filter((entry) => entry.source === "passthrough").map((entry) => [
      entry.name,
      {
        readOnlyHint: entry.annotations.readOnlyHint,
        destructiveHint: entry.annotations.destructiveHint,
      },
    ]),
  ),
);

export const SAP_ADE_PASSTHROUGH_TOOLS: ReadonlyArray<string> = Object.freeze(
  Object.keys(SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS),
);

const getPassthroughToolAnnotations = (
  toolName: string,
): { readonly readOnlyHint: boolean; readonly destructiveHint: boolean } | undefined =>
  Object.hasOwn(SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS, toolName)
    ? SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS[toolName]
    : undefined;

const buildRoleProfileTools = (profile: SapAdeMcpRoleProfile): ReadonlySet<string> =>
  new Set(
    ALLOWED_CONTRACT_TOOLS.filter((entry) => entry.roleProfiles.includes(profile)).map(
      (entry) => entry.name,
    ),
  );

export const SAP_ADE_MCP_ROLE_PROFILE_TOOLS: Readonly<
  Record<SapAdeMcpRoleProfile, ReadonlySet<string>>
> = Object.freeze({
  full: buildRoleProfileTools("full"),
  "read-only": buildRoleProfileTools("read-only"),
  "abap-author": buildRoleProfileTools("abap-author"),
  "cts-ops": buildRoleProfileTools("cts-ops"),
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

// #92/#122: sap_bind_system is restricted exclusively to full and abap-author.
const SAP_ADE_BIND_SYSTEM_PROFILES: ReadonlySet<SapAdeMcpRoleProfile> = new Set([
  "full",
  "abap-author",
]);

export const isSapAdeForbiddenAgentTool = (toolName: string): boolean =>
  SAP_ADE_FORBIDDEN_AGENT_TOOLS.has(toolName);

const isSapAdeToolRoleRestricted = (toolName: string, profile: SapAdeMcpRoleProfile): boolean =>
  toolName === "sap_bind_system" && !SAP_ADE_BIND_SYSTEM_PROFILES.has(profile);

export const isSapAdeToolAllowedInProfile = (
  toolName: string,
  profile: SapAdeMcpRoleProfile = DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
): boolean => {
  if (isSapAdeForbiddenAgentTool(toolName)) return false;
  if (isSapAdeToolRoleRestricted(toolName, profile)) return false;
  if (toolName === "sap_bind_system") return true;
  if (profile === "full") return true;
  return SAP_ADE_MCP_ROLE_PROFILE_TOOLS[profile].has(toolName);
};

export const filterSapAdeAgentTools = <T extends { readonly name: string }>(
  tools: ReadonlyArray<T>,
  profile: SapAdeMcpRoleProfile = DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
): ReadonlyArray<T> => {
  const safeTools = tools.filter(
    (entry) =>
      !isSapAdeForbiddenAgentTool(entry.name) && !isSapAdeToolRoleRestricted(entry.name, profile),
  );
  if (profile === "full") return safeTools;
  const allowed = SAP_ADE_MCP_ROLE_PROFILE_TOOLS[profile];
  return safeTools.filter(
    (entry) =>
      allowed.has(entry.name) || (entry.name === "sap_bind_system" && profile === "abap-author"),
  );
};

export const filterSapAdeAgentToolsForCatalog = <T extends SapAdeAgentToolDefinition>(
  tools: ReadonlyArray<T>,
  profile: SapAdeMcpRoleProfile = DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
): ReadonlyArray<T> => {
  const safeTools = tools.filter(
    (entry) =>
      !isSapAdeForbiddenAgentTool(entry.name) && !isSapAdeToolRoleRestricted(entry.name, profile),
  );
  if (profile === "full") return safeTools;
  if (profile === "read-only") return safeTools.filter(isReadOnlyTool);
  const allowed = SAP_ADE_MCP_ROLE_PROFILE_TOOLS[profile];
  return safeTools.filter(
    (entry) =>
      allowed.has(entry.name) || (entry.name === "sap_bind_system" && profile === "abap-author"),
  );
};

export const isSapAdeToolAllowedInCatalog = (
  toolName: string,
  tools: ReadonlyArray<SapAdeAgentToolDefinition>,
  profile: SapAdeMcpRoleProfile = DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
): boolean => {
  if (isSapAdeForbiddenAgentTool(toolName)) return false;
  if (isSapAdeToolRoleRestricted(toolName, profile)) return false;
  if (toolName === "sap_bind_system") {
    return tools.length === 0 || tools.some((entry) => entry.name === toolName);
  }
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
