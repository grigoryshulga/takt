// oxlint-disable effecttsgo/node-builtin-import -- Tests own real directories and symlinks.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

import {
  SAP_ADE_ANTIGRAVITY_PLUGIN_MANIFEST,
  cleanupAntigravitySapAdeMcpPlugins,
  syncAntigravitySapAdeMcpPlugins,
} from "./antigravityPluginMaterializer.ts";
import type { SapAdeMcpBridgeDescriptor } from "./mcpSeam.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const tempDirs: string[] = [];

const makeStateDir = (): string => {
  const directory = makeTestTempDir("sap-ade-antigravity-");
  tempDirs.push(directory);
  return directory;
};

const makeProfile = (stateDir: string, name = "profile-a"): string => {
  const profile = NodePath.join(stateDir, "providers", "antigravity", name);
  NodeFS.mkdirSync(NodePath.join(profile, "config"), { recursive: true, mode: 0o700 });
  return profile;
};

const pluginDirectory = (profile: string): string =>
  NodePath.join(profile, "config", "plugins", "sap-ade");

const configPath = (profile: string): string =>
  NodePath.join(pluginDirectory(profile), "mcp_config.json");

interface PluginMcpConfig {
  readonly mcpServers: Record<
    string,
    { command: string; args: ReadonlyArray<string>; env: Record<string, string> }
  >;
}

const readPluginConfig = (profile: string): PluginMcpConfig =>
  JSON.parse(NodeFS.readFileSync(configPath(profile), "utf8")) as PluginMcpConfig;

const bridge = {
  url: "http://127.0.0.1:4310/mcp/sap-ade",
  token: "bridge-token-1",
  nodeCommand: "/usr/bin/node",
  scriptPath: "/state/sap-ade/mcp-stdio-bridge.mjs",
} satisfies SapAdeMcpBridgeDescriptor;

const sync = (stateDir: string, overrides: Partial<SapAdeMcpBridgeDescriptor> = {}): void => {
  syncAntigravitySapAdeMcpPlugins({
    stateDir,
    bridge: { ...bridge, ...overrides },
    enabled: true,
  });
};

const modeOf = (targetPath: string): number => NodeFS.statSync(targetPath).mode & 0o777;

afterEach(() => {
  for (const directory of tempDirs.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("Antigravity SAP ADE plugin materializer", () => {
  it("materializes plugin.json and an owner-only mcp_config.json for every profile", () => {
    const stateDir = makeStateDir();
    const first = makeProfile(stateDir, "profile-a");
    const second = makeProfile(stateDir, "profile-b");

    sync(stateDir);

    for (const profile of [first, second]) {
      expect(
        NodeFS.readFileSync(NodePath.join(pluginDirectory(profile), "plugin.json"), "utf8"),
      ).toBe(SAP_ADE_ANTIGRAVITY_PLUGIN_MANIFEST);
      expect(readPluginConfig(profile)).toEqual({
        mcpServers: {
          "sap-ade": {
            command: "/usr/bin/node",
            args: ["/state/sap-ade/mcp-stdio-bridge.mjs"],
            env: {
              SAP_ADE_MCP_URL: "http://127.0.0.1:4310/mcp/sap-ade",
              SAP_ADE_MCP_TOKEN: "bridge-token-1",
            },
          },
        },
      });
      expect(modeOf(configPath(profile))).toBe(0o600);
      expect(modeOf(pluginDirectory(profile))).toBe(0o700);
    }
  });

  it("propagates ELECTRON_RUN_AS_NODE and non-full role profiles", () => {
    const stateDir = makeStateDir();
    const profile = makeProfile(stateDir);

    sync(stateDir, { electronRunAsNode: true, roleProfile: "read-only" });

    expect(readPluginConfig(profile).mcpServers["sap-ade"]?.env).toEqual({
      SAP_ADE_MCP_URL: "http://127.0.0.1:4310/mcp/sap-ade",
      SAP_ADE_MCP_TOKEN: "bridge-token-1",
      ELECTRON_RUN_AS_NODE: "1",
      SAP_ADE_MCP_ROLE_PROFILE: "read-only",
    });

    sync(stateDir, { electronRunAsNode: false, roleProfile: undefined });

    expect(readPluginConfig(profile).mcpServers["sap-ade"]?.env).toEqual({
      SAP_ADE_MCP_URL: "http://127.0.0.1:4310/mcp/sap-ade",
      SAP_ADE_MCP_TOKEN: "bridge-token-1",
    });
  });

  it("omits SAP_ADE_MCP_ROLE_PROFILE for the full profile", () => {
    const stateDir = makeStateDir();
    const profile = makeProfile(stateDir);

    sync(stateDir, { roleProfile: "full" });

    expect(readPluginConfig(profile).mcpServers["sap-ade"]?.env).not.toHaveProperty(
      "SAP_ADE_MCP_ROLE_PROFILE",
    );
  });

  it("rewrites mcp_config.json when the token or role profile rotates", () => {
    const stateDir = makeStateDir();
    const profile = makeProfile(stateDir);

    sync(stateDir, { token: "token-before" });
    expect(readPluginConfig(profile).mcpServers["sap-ade"]?.env).toMatchObject({
      SAP_ADE_MCP_TOKEN: "token-before",
    });

    sync(stateDir, { token: "token-after", roleProfile: "abap-author" });
    expect(readPluginConfig(profile).mcpServers["sap-ade"]?.env).toEqual({
      SAP_ADE_MCP_URL: "http://127.0.0.1:4310/mcp/sap-ade",
      SAP_ADE_MCP_TOKEN: "token-after",
      SAP_ADE_MCP_ROLE_PROFILE: "abap-author",
    });
  });

  it("removes only the managed plugin when agent MCP is disabled or on cleanup", () => {
    const stateDir = makeStateDir();
    const profile = makeProfile(stateDir);
    const userPlugin = NodePath.join(profile, "config", "plugins", "user-plugin");
    NodeFS.mkdirSync(userPlugin, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(userPlugin, "plugin.json"), '{"name":"user-plugin"}\n');

    sync(stateDir);
    expect(NodeFS.existsSync(pluginDirectory(profile))).toBe(true);

    syncAntigravitySapAdeMcpPlugins({ stateDir, bridge, enabled: false });
    expect(NodeFS.existsSync(pluginDirectory(profile))).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(userPlugin, "plugin.json"))).toBe(true);

    sync(stateDir);
    cleanupAntigravitySapAdeMcpPlugins(stateDir);
    expect(NodeFS.existsSync(pluginDirectory(profile))).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(userPlugin, "plugin.json"))).toBe(true);
  });

  it("never writes through a symlinked plugins directory escaping the state directory", () => {
    const stateDir = makeStateDir();
    const profile = makeProfile(stateDir);
    const outside = makeStateDir();
    const externalPlugins = NodePath.join(outside, "plugins");
    NodeFS.mkdirSync(externalPlugins, { recursive: true });
    NodeFS.rmSync(NodePath.join(profile, "config", "plugins"), { recursive: true, force: true });
    NodeFS.symlinkSync(externalPlugins, NodePath.join(profile, "config", "plugins"), "dir");

    sync(stateDir);

    expect(NodeFS.readdirSync(externalPlugins)).toEqual([]);
    expect(NodeFS.lstatSync(NodePath.join(profile, "config", "plugins")).isSymbolicLink()).toBe(
      true,
    );

    cleanupAntigravitySapAdeMcpPlugins(stateDir);
    expect(NodeFS.readdirSync(externalPlugins)).toEqual([]);
  });

  it("never follows a symlinked config directory escaping the state directory", () => {
    const stateDir = makeStateDir();
    const profile = makeProfile(stateDir);
    const outside = makeStateDir();
    const externalConfig = NodePath.join(outside, "config");
    NodeFS.mkdirSync(externalConfig, { recursive: true });
    NodeFS.rmSync(NodePath.join(profile, "config"), { recursive: true, force: true });
    NodeFS.symlinkSync(externalConfig, NodePath.join(profile, "config"), "dir");

    sync(stateDir);

    expect(NodeFS.readdirSync(externalConfig)).toEqual([]);
    expect(NodeFS.existsSync(NodePath.join(profile, "config", "plugins"))).toBe(false);

    cleanupAntigravitySapAdeMcpPlugins(stateDir);
    expect(NodeFS.readdirSync(externalConfig)).toEqual([]);
  });

  it("leaves a symlinked sap-ade plugin and its target untouched", () => {
    const stateDir = makeStateDir();
    const profile = makeProfile(stateDir);
    const outside = makeStateDir();
    const target = NodePath.join(outside, "target-plugin");
    NodeFS.mkdirSync(target, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(target, "plugin.json"), '{"name":"target"}\n');
    NodeFS.mkdirSync(NodePath.join(profile, "config", "plugins"), { recursive: true });
    NodeFS.symlinkSync(target, pluginDirectory(profile), "dir");

    cleanupAntigravitySapAdeMcpPlugins(stateDir);

    expect(NodeFS.readFileSync(NodePath.join(target, "plugin.json"), "utf8")).toBe(
      '{"name":"target"}\n',
    );
    expect(NodeFS.lstatSync(pluginDirectory(profile)).isSymbolicLink()).toBe(true);
  });

  it("skips a symlinked profile directory escaping the Antigravity root", () => {
    const stateDir = makeStateDir();
    const antigravityRoot = NodePath.join(stateDir, "providers", "antigravity");
    NodeFS.mkdirSync(antigravityRoot, { recursive: true });
    const outside = makeStateDir();
    const externalProfile = NodePath.join(outside, "profile");
    NodeFS.mkdirSync(NodePath.join(externalProfile, "config"), { recursive: true });
    NodeFS.symlinkSync(externalProfile, NodePath.join(antigravityRoot, "linked"), "dir");

    sync(stateDir);

    expect(NodeFS.readdirSync(NodePath.join(externalProfile, "config"))).toEqual([]);
  });

  it("is a clean no-op when providers/antigravity does not exist", () => {
    const stateDir = makeStateDir();

    expect(() => sync(stateDir)).not.toThrow();
    expect(() => cleanupAntigravitySapAdeMcpPlugins(stateDir)).not.toThrow();
    expect(NodeFS.existsSync(NodePath.join(stateDir, "providers"))).toBe(false);
  });
});
