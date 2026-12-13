// oxlint-disable effecttsgo/node-builtin-import -- Materializes the managed plugin inside T3's private Antigravity GEMINI_HOME.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  SAP_ADE_ELECTRON_RUN_AS_NODE_VARIABLE,
  SAP_ADE_MCP_ROLE_PROFILE_VARIABLE,
  SAP_ADE_MCP_SERVER_NAME,
  SAP_ADE_MCP_TOKEN_VARIABLE,
  SAP_ADE_MCP_URL_VARIABLE,
  type SapAdeMcpBridgeDescriptor,
} from "./mcpSeam.ts";

/**
 * Antigravity discovers MCP servers for subagents from `<GEMINI_HOME>/config/plugins/<name>/`,
 * not from the parent session's ACP `session/new` `mcpServers`. T3 Code keeps a private
 * GEMINI_HOME per profile under `<stateDir>/providers/antigravity/<hash>/`, so the adapter
 * mirrors the ephemeral bridge there as a managed plugin.
 */
export const SAP_ADE_ANTIGRAVITY_PLUGIN_NAME = "sap-ade";
export const SAP_ADE_ANTIGRAVITY_PLUGIN_MANIFEST = `{ "name": "sap-ade" }\n`;

const PLUGIN_MANIFEST_FILE_NAME = "plugin.json";
const PLUGIN_MCP_CONFIG_FILE_NAME = "mcp_config.json";

export interface SyncAntigravitySapAdeMcpPluginsInput {
  readonly stateDir: string;
  readonly bridge: SapAdeMcpBridgeDescriptor | undefined;
  readonly enabled: boolean;
}

interface AntigravityPluginRoot {
  readonly realPath: string;
  readonly profiles: ReadonlyArray<string>;
}

const isNotFoundError = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  (error as { code?: unknown }).code === "ENOENT";

const isWithin = (parent: string, child: string): boolean =>
  child === parent || child.startsWith(`${parent}${NodePath.sep}`);

const chmodQuietly = (targetPath: string, mode: number): void => {
  try {
    NodeFS.chmodSync(targetPath, mode);
  } catch {
    // Best effort: the file stays owner-only on platforms that ignore chmod.
  }
};

/** Writes through a same-directory temp file so a crash never leaves a truncated token file. */
const writeFileAtomic = (targetPath: string, content: string, mode: number): void => {
  const directory = NodePath.dirname(targetPath);
  const tempPath = NodePath.join(
    directory,
    `.${NodePath.basename(targetPath)}.${NodeCrypto.randomUUID()}.tmp`,
  );
  NodeFS.writeFileSync(tempPath, content, { encoding: "utf8", mode });
  try {
    chmodQuietly(tempPath, mode);
    NodeFS.renameSync(tempPath, targetPath);
  } catch (error) {
    try {
      NodeFS.unlinkSync(tempPath);
    } catch {
      // Temp file already removed.
    }
    throw error;
  }
};

/** The Antigravity root is a clean no-op until a profile has been prepared at least once. */
const resolveAntigravityPluginRoot = (stateDir: string): AntigravityPluginRoot | undefined => {
  const root = NodePath.join(stateDir, "providers", "antigravity");
  let realPath: string;
  try {
    if (!NodeFS.lstatSync(root).isDirectory()) return undefined;
    realPath = NodeFS.realpathSync(root);
  } catch {
    return undefined;
  }

  let entries: ReadonlyArray<NodeFS.Dirent>;
  try {
    entries = NodeFS.readdirSync(realPath, { withFileTypes: true });
  } catch {
    return undefined;
  }

  const profiles: Array<string> = [];
  for (const entry of entries) {
    // Dirent flags come from lstat, so a symlinked profile never looks like a directory.
    if (!entry.isDirectory()) continue;
    const profileDirectory = NodePath.join(realPath, entry.name);
    try {
      if (!isWithin(realPath, NodeFS.realpathSync(profileDirectory))) continue;
    } catch {
      continue;
    }
    profiles.push(profileDirectory);
  }
  return { realPath, profiles };
};

/**
 * Accepts only real directories that resolve inside the Antigravity root. Never follows a
 * symlink, so a profile cannot redirect writes into the user's own `~/.gemini` or elsewhere.
 */
const resolveSafeDirectory = (
  directory: string,
  root: AntigravityPluginRoot,
  create: boolean,
): boolean => {
  let info: NodeFS.Stats;
  try {
    info = NodeFS.lstatSync(directory);
  } catch (error) {
    if (!isNotFoundError(error) || !create) return false;
    try {
      NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
      info = NodeFS.lstatSync(directory);
    } catch {
      return false;
    }
  }

  if (!info.isDirectory() || info.isSymbolicLink()) return false;
  try {
    return isWithin(root.realPath, NodeFS.realpathSync(directory));
  } catch {
    return false;
  }
};

const removeManagedPlugin = (pluginDirectory: string, root: AntigravityPluginRoot): void => {
  let info: NodeFS.Stats;
  try {
    info = NodeFS.lstatSync(pluginDirectory);
  } catch {
    return;
  }
  if (!info.isDirectory() || info.isSymbolicLink()) return;
  try {
    if (!isWithin(root.realPath, NodeFS.realpathSync(pluginDirectory))) return;
  } catch {
    return;
  }
  // Recursive remove keeps the value a directory: a symlink inside it is unlinked, not followed.
  NodeFS.rmSync(pluginDirectory, { recursive: true, force: true });
};

const mcpConfigDocument = (bridge: SapAdeMcpBridgeDescriptor): string => {
  const env: Record<string, string> = {
    [SAP_ADE_MCP_URL_VARIABLE]: bridge.url,
    [SAP_ADE_MCP_TOKEN_VARIABLE]: bridge.token,
  };
  if (bridge.electronRunAsNode === true) {
    env[SAP_ADE_ELECTRON_RUN_AS_NODE_VARIABLE] = "1";
  }
  if (bridge.roleProfile !== undefined && bridge.roleProfile !== "full") {
    env[SAP_ADE_MCP_ROLE_PROFILE_VARIABLE] = bridge.roleProfile;
  }
  return `${JSON.stringify(
    {
      mcpServers: {
        [SAP_ADE_MCP_SERVER_NAME]: {
          command: bridge.nodeCommand,
          args: [bridge.scriptPath],
          env,
        },
      },
    },
    null,
    2,
  )}\n`;
};

const materializeManagedPlugin = (
  pluginDirectory: string,
  bridge: SapAdeMcpBridgeDescriptor,
  root: AntigravityPluginRoot,
): void => {
  NodeFS.mkdirSync(pluginDirectory, { recursive: true, mode: 0o700 });
  if (!resolveSafeDirectory(pluginDirectory, root, false)) return;
  chmodQuietly(pluginDirectory, 0o700);
  writeFileAtomic(
    NodePath.join(pluginDirectory, PLUGIN_MANIFEST_FILE_NAME),
    SAP_ADE_ANTIGRAVITY_PLUGIN_MANIFEST,
    0o600,
  );
  writeFileAtomic(
    NodePath.join(pluginDirectory, PLUGIN_MCP_CONFIG_FILE_NAME),
    mcpConfigDocument(bridge),
    0o600,
  );
};

const syncProfile = (
  profileDirectory: string,
  root: AntigravityPluginRoot,
  bridge: SapAdeMcpBridgeDescriptor | undefined,
): void => {
  const materialize = bridge !== undefined;
  const configDirectory = NodePath.join(profileDirectory, "config");
  if (!resolveSafeDirectory(configDirectory, root, materialize)) return;
  const pluginsDirectory = NodePath.join(configDirectory, "plugins");
  if (!resolveSafeDirectory(pluginsDirectory, root, materialize)) return;

  const pluginDirectory = NodePath.join(pluginsDirectory, SAP_ADE_ANTIGRAVITY_PLUGIN_NAME);
  if (bridge === undefined) {
    removeManagedPlugin(pluginDirectory, root);
    return;
  }
  materializeManagedPlugin(pluginDirectory, bridge, root);
};

/**
 * Mirrors the ephemeral `sap-ade` MCP bridge into every prepared Antigravity profile so
 * `invoke_subagent` sessions load it. Every filesystem failure is non-fatal: a profile that
 * cannot be written simply keeps the parent session's ACP-provided MCP server.
 */
export const syncAntigravitySapAdeMcpPlugins = (
  input: SyncAntigravitySapAdeMcpPluginsInput,
): void => {
  try {
    const root = resolveAntigravityPluginRoot(input.stateDir);
    if (root === undefined) return;
    const bridge = input.enabled ? input.bridge : undefined;
    for (const profileDirectory of root.profiles) {
      try {
        syncProfile(profileDirectory, root, bridge);
      } catch {
        // One unwritable profile must not block the others or the server.
      }
    }
  } catch {
    // The plugin mirror is best effort; the ACP session still receives `sap-ade`.
  }
};

/** Server shutdown: the loopback token dies with the process, so its on-disk copies go too. */
export const cleanupAntigravitySapAdeMcpPlugins = (stateDir: string): void => {
  syncAntigravitySapAdeMcpPlugins({ stateDir, bridge: undefined, enabled: false });
};
