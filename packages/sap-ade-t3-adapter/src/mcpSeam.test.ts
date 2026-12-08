import {
  DEFAULT_SERVER_SETTINGS,
  type McpServers,
  type ProjectId,
  type ServerSettings,
} from "@t3tools/contracts";
import { afterEach, describe, expect, it } from "@effect/vitest";

import {
  SAP_ADE_MCP_ROLE_PROFILE_VARIABLE,
  SAP_ADE_MCP_SERVER_NAME,
  getActiveSapAdeMcpBridge,
  registerActiveSapAdeMcpBridge,
  resolveProjectSettings,
  setSapAdeMcpEnabled,
  withSapAdeMcpServers,
} from "./mcpSeam.ts";

const bridge = {
  url: "http://127.0.0.1:4310/mcp/sap-ade",
  token: "bridge-token",
  nodeCommand: "/usr/bin/node",
  scriptPath: "/state/sap-ade/mcp-stdio-bridge.mjs",
};

afterEach(() => {
  registerActiveSapAdeMcpBridge(undefined);
  setSapAdeMcpEnabled(true);
});

describe("SAP ADE MCP seam", () => {
  it("returns the same reference when no bridge is active", () => {
    const servers: McpServers = {};
    expect(withSapAdeMcpServers(servers)).toBe(servers);
  });

  it("returns the same reference when the user turned agent MCP off", () => {
    registerActiveSapAdeMcpBridge(bridge);
    setSapAdeMcpEnabled(false);
    const servers: McpServers = {};
    expect(withSapAdeMcpServers(servers)).toBe(servers);
  });

  it("injects a dot-free stdio server pointed at the bridge", () => {
    registerActiveSapAdeMcpBridge(bridge);
    const injected = withSapAdeMcpServers({}, "project-1" as ProjectId);
    const server = injected[SAP_ADE_MCP_SERVER_NAME];
    expect(server).toBeDefined();
    expect(server?.enabled).toBe(true);
    if (server?.transport.type !== "stdio") throw new Error("expected stdio transport");
    expect(server.transport.command).toBe("/usr/bin/node");
    expect(server.transport.args).toEqual(["/state/sap-ade/mcp-stdio-bridge.mjs"]);
    expect(server.transport.env).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "SAP_ADE_MCP_URL", value: bridge.url }),
        expect.objectContaining({
          name: "SAP_ADE_MCP_TOKEN",
          value: bridge.token,
          sensitive: true,
        }),
        expect.objectContaining({ name: "SAP_ADE_PROJECT_ID", value: "project-1" }),
      ]),
    );
    expect(server.transport.env.some((entry) => entry.name === "ELECTRON_RUN_AS_NODE")).toBe(false);
  });

  it("runs the bridge as Node inside packaged Electron", () => {
    registerActiveSapAdeMcpBridge({ ...bridge, electronRunAsNode: true });
    const injected = withSapAdeMcpServers({});
    const server = injected[SAP_ADE_MCP_SERVER_NAME];
    if (server?.transport.type !== "stdio") throw new Error("expected stdio transport");
    expect(server.transport.env).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "ELECTRON_RUN_AS_NODE",
          value: "1",
          sensitive: false,
        }),
      ]),
    );
  });

  it("does not clobber a user-defined sap-ade server", () => {
    registerActiveSapAdeMcpBridge(bridge);
    const servers: McpServers = {
      "sap-ade": {
        enabled: false,
        transport: { type: "stdio", command: "custom", args: [], env: [] },
      },
    };
    expect(withSapAdeMcpServers(servers)).toBe(servers);
  });

  it("registers and clears the active bridge", () => {
    expect(getActiveSapAdeMcpBridge()).toBeUndefined();
    registerActiveSapAdeMcpBridge(bridge);
    expect(getActiveSapAdeMcpBridge()).toEqual(bridge);
    registerActiveSapAdeMcpBridge(undefined);
    expect(getActiveSapAdeMcpBridge()).toBeUndefined();
  });

  it("resolveProjectSettings preserves base project overrides and injects sap-ade when enabled", () => {
    registerActiveSapAdeMcpBridge(bridge);
    const projectId = "project-1" as ProjectId;
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      mcpServers: {
        existing: {
          enabled: true,
          transport: { type: "stdio", command: "existing-cmd", args: [], env: [] },
        },
      },
      projectSettingsOverrides: {
        [projectId]: {
          mcpServers: {
            projectOnly: {
              enabled: true,
              transport: { type: "stdio", command: "project-cmd", args: [], env: [] },
            },
          },
        },
      },
    };

    const resolved = resolveProjectSettings(settings, projectId);
    expect(resolved.sources.mcpServers).toBe("project");
    expect(resolved.settings.mcpServers.existing).toBeDefined();
    expect(resolved.settings.mcpServers.projectOnly).toBeDefined();
    expect(resolved.settings.mcpServers[SAP_ADE_MCP_SERVER_NAME]).toBeDefined();

    setSapAdeMcpEnabled(false);
    const disabled = resolveProjectSettings(settings, projectId);
    expect(disabled.settings.mcpServers.existing).toBeDefined();
    expect(disabled.settings.mcpServers.projectOnly).toBeDefined();
    expect(disabled.settings.mcpServers[SAP_ADE_MCP_SERVER_NAME]).toBeUndefined();
  });

  it("propagates a configured roleProfile into SAP_ADE_MCP_ROLE_PROFILE env var", () => {
    registerActiveSapAdeMcpBridge({ ...bridge, roleProfile: "read-only" });
    const injected = withSapAdeMcpServers({});
    const server = injected[SAP_ADE_MCP_SERVER_NAME];
    if (server?.transport.type !== "stdio") throw new Error("expected stdio transport");
    expect(server.transport.env).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: SAP_ADE_MCP_ROLE_PROFILE_VARIABLE,
          value: "read-only",
          sensitive: false,
        }),
      ]),
    );

    const overridden = withSapAdeMcpServers({}, null, "cts-ops");
    const overriddenServer = overridden[SAP_ADE_MCP_SERVER_NAME];
    if (overriddenServer?.transport.type !== "stdio") throw new Error("expected stdio transport");
    expect(overriddenServer.transport.env).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: SAP_ADE_MCP_ROLE_PROFILE_VARIABLE,
          value: "cts-ops",
          sensitive: false,
        }),
      ]),
    );
  });
});
