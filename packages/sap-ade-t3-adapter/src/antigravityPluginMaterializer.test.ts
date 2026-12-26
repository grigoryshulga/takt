// oxlint-disable effecttsgo/node-builtin-import -- temp fixture files in plugin materializer tests
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  SAP_ADE_ANTIGRAVITY_PLUGIN_NAME,
  cleanupAntigravitySapAdeMcpPlugins,
  syncAntigravitySapAdeMcpPlugins,
} from "./antigravityPluginMaterializer.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const dirs: string[] = [];
const tmpDir = () => {
  const d = makeTestTempDir("sap-ag-");
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) NodeFS.rmSync(d, { recursive: true, force: true });
});

describe("antigravityPluginMaterializer", () => {
  it("materializes plugin config atomically, cleans up on disable, and refuses symlinked profiles", () => {
    const stateDir = tmpDir();
    const profileDir = NodePath.join(stateDir, "providers", "antigravity", "prof-1");
    NodeFS.mkdirSync(profileDir, { recursive: true });
    const outside = tmpDir();
    NodeFS.symlinkSync(outside, NodePath.join(stateDir, "providers", "antigravity", "sym-prof"));

    const bridge = {
      url: "http://127.0.0.1:4444/mcp/sap-ade",
      token: "tok",
      nodeCommand: "node",
      scriptPath: "/tmp/b.mjs",
      roleProfile: "read-only" as const,
    };
    syncAntigravitySapAdeMcpPlugins({ stateDir, bridge, enabled: true });

    const cfgPath = NodePath.join(
      profileDir,
      "config",
      "plugins",
      SAP_ADE_ANTIGRAVITY_PLUGIN_NAME,
      "mcp_config.json",
    );
    expect(NodeFS.existsSync(cfgPath)).toBe(true);
    expect(NodeFS.readFileSync(cfgPath, "utf8")).toContain("SAP_ADE_MCP_ROLE_PROFILE");
    expect(NodeFS.existsSync(NodePath.join(outside, "config"))).toBe(false);

    cleanupAntigravitySapAdeMcpPlugins(stateDir);
    expect(NodeFS.existsSync(cfgPath)).toBe(false);
  });
});
