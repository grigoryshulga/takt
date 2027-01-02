import type { SapAdeMcpRoleProfile } from "@sap-ade/core";
import type { McpServerConfig, McpServers } from "@t3tools/contracts/agentTools";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { resolveProjectSettings as resolveBaseProjectSettings } from "@t3tools/shared/projectSettings";

/** The injected server name must stay dot-free: Codex splits config override keys on every dot. */
export const SAP_ADE_MCP_SERVER_NAME = "sap-ade";
export const DATAGEN_MCP_SERVER_NAME = "datagen";
export const DEFAULT_DATAGEN_BASE_URL = "https://datagen.sklad.itlabs.io";
export const DEFAULT_DATAGEN_OIDC_ISSUER = "https://bkk.itlabs.io/auth/realms/sklad";
export const DEFAULT_DATAGEN_OIDC_CLIENT_ID = "datagen-mcp";
export const SAP_ADE_MCP_URL_VARIABLE = "SAP_ADE_MCP_URL";
export const SAP_ADE_MCP_TOKEN_VARIABLE = "SAP_ADE_MCP_TOKEN";
export const SAP_ADE_MCP_ROLE_PROFILE_VARIABLE = "SAP_ADE_MCP_ROLE_PROFILE";
export const SAP_ADE_PROJECT_ID_VARIABLE = "SAP_ADE_PROJECT_ID";
export const SAP_ADE_THREAD_ID_VARIABLE = "T3CODE_THREAD_ID";
export const SAP_ADE_ELECTRON_RUN_AS_NODE_VARIABLE = "ELECTRON_RUN_AS_NODE";

/**
 * What a spawned `mcp-stdio-bridge.mjs` needs to reach the loopback `/mcp/sap-ade` route.
 * The token is ephemeral and rotates with the server process.
 */
export interface SapAdeMcpBridgeDescriptor {
  /** Loopback base URL, for example `http://127.0.0.1:3773/mcp/sap-ade`. */
  readonly url: string;
  readonly token: string;
  /** The Node executable agents should run the bridge script with. */
  readonly nodeCommand: string;
  /** Absolute path to `<stateDir>/sap-ade/mcp-stdio-bridge.mjs`. */
  readonly scriptPath: string;
  /** Packaged Electron runs the bridge with its own binary, which needs ELECTRON_RUN_AS_NODE. */
  readonly electronRunAsNode?: boolean | undefined;
  /** Optional default MCP tool role profile propagated to spawned stdio bridge sessions. */
  readonly roleProfile?: SapAdeMcpRoleProfile | undefined;
}

export const SAP_ADE_MANAGED_SKILL_SLUGS = ["takt-worktree", "takt-abap-coding"] as const;

let activeBridge: SapAdeMcpBridgeDescriptor | undefined;
let agentMcpEnabled = true;
let sapRepositoryResolver: ((projectId: ProjectId) => boolean) | undefined;

export const registerActiveSapAdeMcpBridge = (
  bridge: SapAdeMcpBridgeDescriptor | undefined,
): void => {
  activeBridge = bridge;
};

export const registerSapRepositoryResolver = (
  resolver: ((projectId: ProjectId) => boolean) | undefined,
): void => {
  sapRepositoryResolver = resolver;
};

export const getActiveSapAdeMcpBridge = (): SapAdeMcpBridgeDescriptor | undefined => activeBridge;

export const setSapAdeMcpEnabled = (enabled: boolean): void => {
  agentMcpEnabled = enabled;
};

export const isSapAdeMcpEnabled = (): boolean => agentMcpEnabled;

export const sapAdeMcpServerConfig = (
  bridge: SapAdeMcpBridgeDescriptor,
  projectId?: ProjectId | null,
  roleProfile?: SapAdeMcpRoleProfile,
): McpServerConfig => {
  const effectiveProfile = roleProfile ?? bridge.roleProfile;
  return {
    enabled: true,
    transport: {
      type: "stdio",
      command: bridge.nodeCommand,
      args: [bridge.scriptPath],
      env: [
        { name: SAP_ADE_MCP_URL_VARIABLE, value: bridge.url, sensitive: false },
        { name: SAP_ADE_MCP_TOKEN_VARIABLE, value: bridge.token, sensitive: true },
        ...(bridge.electronRunAsNode === true
          ? [
              {
                name: SAP_ADE_ELECTRON_RUN_AS_NODE_VARIABLE,
                value: "1",
                sensitive: false,
              },
            ]
          : []),
        ...(effectiveProfile !== undefined && effectiveProfile !== "full"
          ? [
              {
                name: SAP_ADE_MCP_ROLE_PROFILE_VARIABLE,
                value: effectiveProfile,
                sensitive: false,
              },
            ]
          : []),
        ...(projectId === undefined || projectId === null
          ? []
          : [{ name: SAP_ADE_PROJECT_ID_VARIABLE, value: projectId, sensitive: false }]),
      ],
    },
  };
};

export const datagenMcpServerConfig = (
  baseUrl = DEFAULT_DATAGEN_BASE_URL,
  issuer = DEFAULT_DATAGEN_OIDC_ISSUER,
  clientId = DEFAULT_DATAGEN_OIDC_CLIENT_ID,
): McpServerConfig => ({
  enabled: true,
  transport: {
    type: "http",
    url: `${baseUrl.replace(/\/+$/, "")}/mcp`,
    headers: [],
    oauth: {
      clientId,
      issuer,
    },
  },
});

/**
 * Adds the `sap-ade` and default `datagen` servers to every provider session while the feature and
 * the user's `agentMcp` switch are on. User-configured entries for either name always take precedence
 * (opt-out). Returns the input reference unchanged otherwise, so the seam stays inert in tests and
 * when the feature flag is off.
 */
export function withSapAdeMcpServers(
  servers: McpServers,
  projectId?: ProjectId | null,
  roleProfile?: SapAdeMcpRoleProfile,
): McpServers {
  if (!agentMcpEnabled || activeBridge === undefined) return servers;
  const hasSapAde = Object.hasOwn(servers, SAP_ADE_MCP_SERVER_NAME);
  const hasDatagen = Object.hasOwn(servers, DATAGEN_MCP_SERVER_NAME);
  if (hasSapAde && hasDatagen) return servers;
  return {
    ...servers,
    ...(hasSapAde
      ? {}
      : { [SAP_ADE_MCP_SERVER_NAME]: sapAdeMcpServerConfig(activeBridge, projectId, roleProfile) }),
    ...(hasDatagen ? {} : { [DATAGEN_MCP_SERVER_NAME]: datagenMcpServerConfig() }),
  };
}

export const resolveProjectSettings = (settings: ServerSettings, projectId: ProjectId | null) => {
  const resolved = resolveBaseProjectSettings(settings, projectId);
  const disableSapSkills =
    projectId !== null && sapRepositoryResolver !== undefined && !sapRepositoryResolver(projectId);
  const disabledSkills = disableSapSkills
    ? [...new Set([...resolved.settings.disabledSkills, ...SAP_ADE_MANAGED_SKILL_SLUGS])]
    : resolved.settings.disabledSkills;
  return {
    ...resolved,
    settings: {
      ...resolved.settings,
      disabledSkills,
      mcpServers: withSapAdeMcpServers(resolved.settings.mcpServers, projectId),
    },
  };
};
