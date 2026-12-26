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

const SPILLED_SCHEMA: Record<string, unknown> = {
  type: "object",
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

const TRUNCATED_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    structuredContentTruncated: { type: "boolean", const: true },
    reason: { type: "string", enum: ["structured_content_limit_exceeded", "frame_size_limit"] },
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
      not: { anyOf: [{ required: ["spilled"] }, { required: ["structuredContentTruncated"] }] },
    },
    SPILLED_SCHEMA,
    TRUNCATED_SCHEMA,
  ],
});

export const SAP_ADE_FORBIDDEN_AGENT_TOOLS: ReadonlySet<string> = new Set([
  ...SAP_ADE_MCP_TOOLS_CONTRACT.forbiddenForAgent,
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
]);

const ALLOWED_TOOLS: ReadonlyArray<SapAdeMcpToolsContractTool> =
  SAP_ADE_MCP_TOOLS_CONTRACT.tools.filter((e) => !SAP_ADE_FORBIDDEN_AGENT_TOOLS.has(e.name));

export const SAP_ADE_AGENT_TOOLS: ReadonlyArray<SapAdeAgentToolDefinition> = Object.freeze(
  ALLOWED_TOOLS.filter((e) => e.source !== "passthrough").map((e) => ({
    name: e.name,
    description: e.description,
    inputSchema: e.inputSchema,
    outputSchema: wrapSapAdeToolOutputSchema(),
    annotations: e.annotations,
    ...(e.taskSupport === undefined ? {} : { execution: { taskSupport: e.taskSupport } }),
    ...(e.meta === undefined ? {} : { _meta: e.meta }),
  })),
);

const isReadOnlyTool = (e: SapAdeAgentToolDefinition): boolean =>
  e.name === "sap_report_bug" ||
  (typeof e.annotations === "object" &&
    e.annotations !== null &&
    (e.annotations as { readonly readOnlyHint?: unknown }).readOnlyHint === true);

export const SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS: Readonly<
  Record<string, { readonly readOnlyHint: boolean; readonly destructiveHint: boolean }>
> = Object.freeze(
  Object.fromEntries(
    ALLOWED_TOOLS.filter((e) => e.source === "passthrough").map((e) => [
      e.name,
      { readOnlyHint: e.annotations.readOnlyHint, destructiveHint: e.annotations.destructiveHint },
    ]),
  ),
);

export const SAP_ADE_PASSTHROUGH_TOOLS: ReadonlyArray<string> = Object.freeze(
  Object.keys(SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS),
);

const profileSet = (p: SapAdeMcpRoleProfile): ReadonlySet<string> =>
  new Set(ALLOWED_TOOLS.filter((e) => e.roleProfiles.includes(p)).map((e) => e.name));
export const SAP_ADE_MCP_ROLE_PROFILE_TOOLS: Readonly<
  Record<SapAdeMcpRoleProfile, ReadonlySet<string>>
> = Object.freeze({
  full: profileSet("full"),
  "read-only": profileSet("read-only"),
  "abap-author": profileSet("abap-author"),
  "cts-ops": profileSet("cts-ops"),
});

const PROFILE_SET = new Set<string>(SAP_ADE_MCP_ROLE_PROFILES);
export const parseSapAdeMcpRoleProfile = (v: unknown): SapAdeMcpRoleProfile | null =>
  typeof v === "string" && PROFILE_SET.has(v.trim().toLowerCase())
    ? (v.trim().toLowerCase() as SapAdeMcpRoleProfile)
    : null;

export const resolveSapAdeMcpRoleProfile = (
  v: unknown,
  fallback: SapAdeMcpRoleProfile = DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
): SapAdeMcpRoleProfile => {
  if (v === undefined || v === null || (typeof v === "string" && !v.trim())) return fallback;
  const parsed = parseSapAdeMcpRoleProfile(v);
  if (!parsed)
    throw new Error(
      `Unsupported SAP ADE MCP role profile: ${String(v)}. Expected one of: ${SAP_ADE_MCP_ROLE_PROFILES.join(", ")}.`,
    );
  return parsed;
};

// #92/#122: sap_bind_system is restricted exclusively to full and abap-author.
const isRoleRestricted = (name: string, p: SapAdeMcpRoleProfile) =>
  name === "sap_bind_system" && p !== "full" && p !== "abap-author";
export const isSapAdeForbiddenAgentTool = (name: string): boolean =>
  SAP_ADE_FORBIDDEN_AGENT_TOOLS.has(name);

export const isSapAdeToolAllowedInProfile = (
  name: string,
  profile: SapAdeMcpRoleProfile = DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
): boolean =>
  !isSapAdeForbiddenAgentTool(name) &&
  !isRoleRestricted(name, profile) &&
  (name === "sap_bind_system" ||
    profile === "full" ||
    SAP_ADE_MCP_ROLE_PROFILE_TOOLS[profile].has(name));

export const filterSapAdeAgentTools = <T extends { readonly name: string }>(
  tools: ReadonlyArray<T>,
  profile: SapAdeMcpRoleProfile = DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
): ReadonlyArray<T> => tools.filter((e) => isSapAdeToolAllowedInProfile(e.name, profile));

export const filterSapAdeAgentToolsForCatalog = <T extends SapAdeAgentToolDefinition>(
  tools: ReadonlyArray<T>,
  profile: SapAdeMcpRoleProfile = DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
): ReadonlyArray<T> => {
  const safe = tools.filter(
    (e) => !isSapAdeForbiddenAgentTool(e.name) && !isRoleRestricted(e.name, profile),
  );
  if (profile === "full") return safe;
  if (profile === "read-only") return safe.filter(isReadOnlyTool);
  return safe.filter(
    (e) =>
      SAP_ADE_MCP_ROLE_PROFILE_TOOLS[profile].has(e.name) ||
      (e.name === "sap_bind_system" && profile === "abap-author"),
  );
};

export const isSapAdeToolAllowedInCatalog = (
  toolName: string,
  tools: ReadonlyArray<SapAdeAgentToolDefinition>,
  profile: SapAdeMcpRoleProfile = DEFAULT_SAP_ADE_MCP_ROLE_PROFILE,
): boolean => {
  if (isSapAdeForbiddenAgentTool(toolName) || isRoleRestricted(toolName, profile)) return false;
  if (toolName === "sap_bind_system")
    return tools.length === 0 || tools.some((e) => e.name === toolName);
  const pt = Object.hasOwn(SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS, toolName)
    ? SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS[toolName]
    : undefined;
  if (profile === "full")
    return tools.length === 0 || tools.some((e) => e.name === toolName) || pt !== undefined;
  if (profile === "read-only") {
    if (tools.length === 0) return isSapAdeToolAllowedInProfile(toolName, "read-only");
    const entry = tools.find((c) => c.name === toolName);
    return entry
      ? isReadOnlyTool(entry)
      : Boolean(pt?.readOnlyHint && SAP_ADE_MCP_ROLE_PROFILE_TOOLS["read-only"].has(toolName));
  }
  return (
    SAP_ADE_MCP_ROLE_PROFILE_TOOLS[profile].has(toolName) &&
    (tools.length === 0 || tools.some((e) => e.name === toolName) || pt !== undefined)
  );
};
