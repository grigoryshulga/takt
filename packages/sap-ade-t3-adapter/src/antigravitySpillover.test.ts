/* oxlint-disable effecttsgo/node-builtin-import -- temp filesystem fixtures for spillover boundary tests */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  isAntigravitySpilloverFileUri,
  readAntigravitySpilloverJson,
} from "./antigravitySpillover.ts";

describe("antigravitySpillover", () => {
  const tempDirs: string[] = [];

  const mkTmp = () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "takt-ag-spill-"));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("identifies file:// spillover URIs only", () => {
    expect(isAntigravitySpilloverFileUri("file:///tmp/output.txt")).toBe(true);
    expect(isAntigravitySpilloverFileUri(".sap-ade/context/abc.json")).toBe(false);
    expect(isAntigravitySpilloverFileUri(undefined)).toBe(false);
  });

  it("reads valid Antigravity step output JSON inside stateDir/providers/antigravity", () => {
    const stateDir = mkTmp();
    const outPath = NodePath.join(
      stateDir,
      "providers",
      "antigravity",
      "hash123",
      "antigravity-acp",
      "brain",
      "conv-1",
      ".system_generated",
      "steps",
      "17",
      "output.txt",
    );
    NodeFS.mkdirSync(NodePath.dirname(outPath), { recursive: true });
    NodeFS.writeFileSync(
      outPath,
      JSON.stringify({
        environment: { systemId: "RT0", flags: { SD_ENABLED: true }, isolated: true },
        operations: [{ id: "sd.create_order", reversible: true }],
      }),
      "utf8",
    );

    const res = readAntigravitySpilloverJson(stateDir, NodeURL.pathToFileURL(outPath).href);
    expect(res).toEqual({
      ok: true,
      data: {
        found: true,
        data: {
          environment: { systemId: "RT0", flags: { SD_ENABLED: true }, isolated: true },
          operations: [{ id: "sd.create_order", reversible: true }],
        },
      },
    });
  });

  it("returns expired when the spillover file no longer exists", () => {
    const stateDir = mkTmp();
    const missingPath = NodePath.join(
      stateDir,
      "providers",
      "antigravity",
      "hash123",
      "antigravity-acp",
      "brain",
      "conv-1",
      ".system_generated",
      "steps",
      "99",
      "output.txt",
    );
    const res = readAntigravitySpilloverJson(stateDir, NodeURL.pathToFileURL(missingPath).href);
    expect(res).toEqual({ ok: true, data: { found: false, expired: true } });
  });

  it("rejects paths outside providers/antigravity or non-step output files", () => {
    const stateDir = mkTmp();
    const secretFile = NodePath.join(stateDir, "secrets.json");
    NodeFS.writeFileSync(secretFile, JSON.stringify({ secret: true }), "utf8");
    const outsideRes = readAntigravitySpilloverJson(
      stateDir,
      NodeURL.pathToFileURL(secretFile).href,
    );
    expect(outsideRes.ok).toBe(false);

    const wrongName = NodePath.join(
      stateDir,
      "providers",
      "antigravity",
      "hash123",
      ".system_generated",
      "steps",
      "17",
      "other.json",
    );
    NodeFS.mkdirSync(NodePath.dirname(wrongName), { recursive: true });
    NodeFS.writeFileSync(wrongName, JSON.stringify({ ok: true }), "utf8");
    const wrongNameRes = readAntigravitySpilloverJson(
      stateDir,
      NodeURL.pathToFileURL(wrongName).href,
    );
    expect(wrongNameRes.ok).toBe(false);
  });
});
