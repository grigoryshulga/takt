// @effect-diagnostics nodeBuiltinImport:off -- Tests use real files to verify modes, worktree paths, and SQLite WAL behavior.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { makeTestTempDir } from "./testing/tempDir.ts";

import { resolveSapAdeSidecar, sapAdeSidecarBinaryName } from "./sidecarPath.ts";

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const directory = makeTestTempDir("sap-ade-sidecar-");
  tempDirs.push(directory);
  return directory;
};

const writeExecutable = (path: string): void => {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFS.writeFileSync(path, "#!/bin/sh\n", { mode: 0o755 });
  NodeFS.chmodSync(path, 0o755);
};

afterEach(() => {
  for (const directory of tempDirs.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("SAP ADE sidecar resolution", () => {
  it("names the binary per platform", () => {
    expect(sapAdeSidecarBinaryName("win32")).toBe("sap-headless-mcp.exe");
    expect(sapAdeSidecarBinaryName("linux")).toBe("sap-headless-mcp");
  });

  it("prefers an explicit absolute executable", () => {
    const root = makeTempDir();
    const configured = NodePath.join(root, "custom-sap-headless-mcp");
    const workspaceBinDir = NodePath.join(root, "bin");
    writeExecutable(configured);
    writeExecutable(NodePath.join(workspaceBinDir, "linux-x64", "sap-headless-mcp"));
    const resolution = resolveSapAdeSidecar({
      platform: "linux",
      arch: "x64",
      env: {},
      configuredPath: configured,
      workspaceBinDir,
    });
    expect(resolution).toEqual({ available: true, executable: configured, source: "configured" });
  });

  it("resolves the Electron extraResources copy second", () => {
    const root = makeTempDir();
    const resourcesPath = NodePath.join(root, "resources");
    const packaged = NodePath.join(
      resourcesPath,
      "sap-ade",
      "bin",
      "linux-x64",
      "sap-headless-mcp",
    );
    const workspaceBinDir = NodePath.join(root, "bin");
    writeExecutable(packaged);
    writeExecutable(NodePath.join(workspaceBinDir, "linux-x64", "sap-headless-mcp"));
    const resolution = resolveSapAdeSidecar({
      platform: "linux",
      arch: "x64",
      env: {},
      resourcesPath,
      workspaceBinDir,
    });
    expect(resolution).toEqual({ available: true, executable: packaged, source: "resources" });
  });

  it("resolves the workspace bin tree third", () => {
    const root = makeTempDir();
    const workspaceBinDir = NodePath.join(root, "bin");
    const workspace = NodePath.join(workspaceBinDir, "darwin-arm64", "sap-headless-mcp");
    writeExecutable(workspace);
    const resolution = resolveSapAdeSidecar({
      platform: "darwin",
      arch: "arm64",
      env: {},
      workspaceBinDir,
    });
    expect(resolution).toEqual({ available: true, executable: workspace, source: "workspace" });
  });

  it("finds a .exe on Windows PATH without doubling PATHEXT", () => {
    const root = makeTempDir();
    const pathDir = NodePath.join(root, "win-bin");
    const executable = NodePath.join(pathDir, "sap-headless-mcp.exe");
    writeExecutable(executable);
    const resolution = resolveSapAdeSidecar({
      platform: "win32",
      arch: "x64",
      env: { PATH: pathDir, PATHEXT: ".EXE;.CMD;.BAT" },
      workspaceBinDir: NodePath.join(root, "empty-bin"),
    });
    expect(resolution).toEqual({ available: true, executable, source: "path" });
  });

  it("falls back to PATH and finally reports missing", () => {
    const root = makeTempDir();
    const pathDir = NodePath.join(root, "path-bin");
    const onPath = NodePath.join(pathDir, "sap-headless-mcp");
    writeExecutable(onPath);
    const found = resolveSapAdeSidecar({
      platform: "linux",
      arch: "x64",
      env: { PATH: `${pathDir}:/usr/bin` },
      workspaceBinDir: NodePath.join(root, "empty-bin"),
    });
    expect(found).toEqual({ available: true, executable: onPath, source: "path" });

    const missing = resolveSapAdeSidecar({
      platform: "linux",
      arch: "x64",
      env: { PATH: "/nonexistent" },
      workspaceBinDir: NodePath.join(root, "empty-bin"),
    });
    expect(missing).toEqual({
      available: false,
      executable: "sap-headless-mcp",
      source: "missing",
    });
  });
});
