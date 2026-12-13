// oxlint-disable effecttsgo/node-builtin-import -- Tests use real files to verify modes, worktree paths, and SQLite WAL behavior.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { makeTestTempDir } from "../testing/tempDir.ts";

import { createSapAdeSettingsPort } from "./settingsJson.ts";

const tempDirs: string[] = [];

const makePort = () => {
  const directory = makeTestTempDir("sap-ade-settings-");
  tempDirs.push(directory);
  return createSapAdeSettingsPort({
    settingsPath: NodePath.join(directory, "nested", "settings.json"),
  });
};

afterEach(() => {
  for (const directory of tempDirs.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("SAP ADE settings port", () => {
  it("returns defaults from get() before any commit", async () => {
    const port = makePort();
    expect(await port.get("agentMcp")).toBe(true);
    expect(await port.get("allowUnprotectedFileSecrets")).toBe(false);
    expect(await port.get("executable")).toBe("");
    expect(await port.get("mcpRoleProfile")).toBe("full");
    expect(await port.get("mcpSpillThresholdBytes")).toBe(8192);
    expect(await port.get("unknown")).toBeUndefined();
  });

  it("removes the temporary file when the atomic rename fails", async () => {
    const port = makePort();
    const directory = NodePath.dirname(port.settingsPath);
    NodeFS.mkdirSync(directory, { recursive: true });
    NodeFS.mkdirSync(port.settingsPath, { recursive: true });
    await expect(port.set("agentMcp", false)).rejects.toThrow();
    const leftover = NodeFS.readdirSync(directory).filter((name) => name.endsWith(".tmp"));
    expect(leftover).toEqual([]);
  });

  it("starts from safe defaults", async () => {
    const port = makePort();
    expect(port.values).toEqual({
      agentMcp: true,
      allowUnprotectedFileSecrets: false,
      executable: "",
      mcpRoleProfile: "full",
      mcpSpillThresholdBytes: 8192,
    });
    expect(await port.getAll()).toEqual(port.values);
  });

  it("writes atomically with 0o600 and reloads the committed values", async () => {
    const port = makePort();
    await port.set("agentMcp", false);
    await port.set("executable", "/opt/sap/sap-ade-sidecar");
    expect(port.values.agentMcp).toBe(false);
    expect(port.values.executable).toBe("/opt/sap/sap-ade-sidecar");
    if (NodePath.sep !== "\\") {
      expect(NodeFS.statSync(port.settingsPath).mode & 0o777).toBe(0o600);
    }
    const reloaded = createSapAdeSettingsPort({ settingsPath: port.settingsPath });
    expect(reloaded.values.agentMcp).toBe(false);
    expect(reloaded.values.executable).toBe("/opt/sap/sap-ade-sidecar");
  });

  it("notifies listeners after commit and supports unsubscribe", async () => {
    const port = makePort();
    const seen: string[] = [];
    const unsubscribe = port.onDidChange(({ key }) => seen.push(key));
    await port.set("agentMcp", false);
    unsubscribe();
    await port.set("agentMcp", true);
    expect(seen).toEqual(["agentMcp"]);
  });

  it("preserves unknown keys and recovers from corrupt files", async () => {
    const port = makePort();
    await port.set("profiles", [{ id: "legacy" }]);
    expect(await port.get("profiles")).toEqual([{ id: "legacy" }]);
    expect(port.values.agentMcp).toBe(true);

    NodeFS.writeFileSync(port.settingsPath, "{ not json");
    expect(port.reload()).toEqual({
      agentMcp: true,
      allowUnprotectedFileSecrets: false,
      executable: "",
      mcpRoleProfile: "full",
      mcpSpillThresholdBytes: 8192,
    });
  });

  it("sanitizes mcpRoleProfile and mcpSpillThresholdBytes values", async () => {
    const port = makePort();
    await port.set("mcpRoleProfile", "READ-ONLY");
    await port.set("mcpSpillThresholdBytes", 4096);
    expect(port.values.mcpRoleProfile).toBe("read-only");
    expect(port.values.mcpSpillThresholdBytes).toBe(4096);

    await port.set("mcpRoleProfile", "invalid-role");
    await port.set("mcpSpillThresholdBytes", -10);
    expect(port.values.mcpRoleProfile).toBe("full");
    expect(port.values.mcpSpillThresholdBytes).toBe(8192);
  });
});
