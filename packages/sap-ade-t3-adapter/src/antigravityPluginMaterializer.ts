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

export const SAP_ADE_ANTIGRAVITY_PLUGIN_NAME = "sap-ade";
export const SAP_ADE_ANTIGRAVITY_PLUGIN_MANIFEST = `{ "name": "sap-ade" }\n`;

export interface SyncAntigravitySapAdeMcpPluginsInput {
  readonly stateDir: string;
  readonly bridge: SapAdeMcpBridgeDescriptor | undefined;
  readonly enabled: boolean;
}

const isWithin = (parent: string, child: string): boolean =>
  child === parent || child.startsWith(`${parent}${NodePath.sep}`);

const writeAtomic = (targetPath: string, content: string): void => {
  const tmp = NodePath.join(
    NodePath.dirname(targetPath),
    `.${NodePath.basename(targetPath)}.${NodeCrypto.randomUUID()}.tmp`,
  );
  NodeFS.writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
  try {
    try {
      NodeFS.chmodSync(tmp, 0o600);
    } catch {}
    NodeFS.renameSync(tmp, targetPath);
  } catch (err) {
    try {
      NodeFS.unlinkSync(tmp);
    } catch {}
    throw err;
  }
};

const safeDir = (dir: string, realRoot: string, create: boolean): boolean => {
  let info: NodeFS.Stats;
  try {
    info = NodeFS.lstatSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT" || !create) return false;
    try {
      NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
      info = NodeFS.lstatSync(dir);
    } catch {
      return false;
    }
  }
  if (!info.isDirectory() || info.isSymbolicLink()) return false;
  try {
    return isWithin(realRoot, NodeFS.realpathSync(dir));
  } catch {
    return false;
  }
};

export const syncAntigravitySapAdeMcpPlugins = (
  input: SyncAntigravitySapAdeMcpPluginsInput,
): void => {
  try {
    const rootDir = NodePath.join(input.stateDir, "providers", "antigravity");
    if (!NodeFS.lstatSync(rootDir).isDirectory()) return;
    const realRoot = NodeFS.realpathSync(rootDir);
    const bridge = input.enabled ? input.bridge : undefined;
    for (const entry of NodeFS.readdirSync(realRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const profileDir = NodePath.join(realRoot, entry.name);
      try {
        if (!isWithin(realRoot, NodeFS.realpathSync(profileDir))) continue;
        const configDir = NodePath.join(profileDir, "config");
        const pluginsDir = NodePath.join(configDir, "plugins");
        if (
          !safeDir(configDir, realRoot, bridge !== undefined) ||
          !safeDir(pluginsDir, realRoot, bridge !== undefined)
        )
          continue;
        const pluginDir = NodePath.join(pluginsDir, SAP_ADE_ANTIGRAVITY_PLUGIN_NAME);
        if (!bridge) {
          if (safeDir(pluginDir, realRoot, false))
            NodeFS.rmSync(pluginDir, { recursive: true, force: true });
          continue;
        }
        NodeFS.mkdirSync(pluginDir, { recursive: true, mode: 0o700 });
        if (!safeDir(pluginDir, realRoot, false)) continue;
        try {
          NodeFS.chmodSync(pluginDir, 0o700);
        } catch {}
        const env: Record<string, string> = {
          [SAP_ADE_MCP_URL_VARIABLE]: bridge.url,
          [SAP_ADE_MCP_TOKEN_VARIABLE]: bridge.token,
          ...(bridge.electronRunAsNode ? { [SAP_ADE_ELECTRON_RUN_AS_NODE_VARIABLE]: "1" } : {}),
          ...(bridge.roleProfile && bridge.roleProfile !== "full"
            ? { [SAP_ADE_MCP_ROLE_PROFILE_VARIABLE]: bridge.roleProfile }
            : {}),
        };
        writeAtomic(NodePath.join(pluginDir, "plugin.json"), SAP_ADE_ANTIGRAVITY_PLUGIN_MANIFEST);
        writeAtomic(
          NodePath.join(pluginDir, "mcp_config.json"),
          `${JSON.stringify({ mcpServers: { [SAP_ADE_MCP_SERVER_NAME]: { command: bridge.nodeCommand, args: [bridge.scriptPath], env } } }, null, 2)}\n`,
        );
      } catch {}
    }
  } catch {}
};

export const cleanupAntigravitySapAdeMcpPlugins = (stateDir: string): void =>
  syncAntigravitySapAdeMcpPlugins({ stateDir, bridge: undefined, enabled: false });
