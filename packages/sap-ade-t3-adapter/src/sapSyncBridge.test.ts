// oxlint-disable effecttsgo/node-builtin-import -- temp workspace files in SAP sync bridge tests
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { createSapAdeSettingsPort } from "./ports/settingsJson.ts";
import { createSapAdeProjectSettingsStore } from "./projectSettings.ts";
import {
  assertNoPlaintextSecrets,
  computeSapSyncDigest,
  filterInternalProjectSettings,
  mergeCoreAndHostSyncImport,
  mergeHostIntoSyncExport,
  normalizeSapSyncDigest,
  type SapSyncImportResult,
  type SapSyncSnapshot,
} from "./sapSyncBridge.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const dirs: string[] = [];
const tmpDir = () => {
  const d = makeTestTempDir("sap-sync-");
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) NodeFS.rmSync(d, { recursive: true, force: true });
});

const baseSnapshot = (): SapSyncSnapshot => {
  const base = {
    schemaVersion: 1 as const,
    revision: 2,
    updatedAt: "2026-04-01T10:00:00.000Z",
    settings: {
      agentMcp: true,
      timeoutSeconds: 45,
      mcpRoleProfile: "full" as const,
      mcpSpillThresholdBytes: 8192,
      defaultGit: null,
    },
    profiles: [],
    projectSettings: [],
  };
  return { ...base, digest: computeSapSyncDigest(base) };
};

describe("sapSyncBridge", () => {
  it("rejects plaintext secrets and embedded secrets in snapshots", () => {
    expect(() => assertNoPlaintextSecrets({ password: "secret" })).toThrow(/Plaintext secret/i);
    expect(() =>
      assertNoPlaintextSecrets({
        prWritingStyle: {
          mode: "custom",
          customInstructions: "Authorization: Bearer supersecret123",
        },
      }),
    ).toThrow(/Plaintext secret/i);
    expect(() => assertNoPlaintextSecrets(baseSnapshot())).not.toThrow();
  });

  it("merges host settings and projectSettings on export and import without mutating on dryRun", async () => {
    const dir = tmpDir();
    const settings = createSapAdeSettingsPort({
      settingsPath: NodePath.join(dir, "settings.json"),
    });
    const projects = createSapAdeProjectSettingsStore({
      filePath: NodePath.join(dir, "project-settings.json"),
    });
    await settings.set("agentMcp", false);
    await settings.set("mcpRoleProfile", "abap-author");
    projects.set({
      projectId: "proj-1",
      isSapRepository: true,
      defaultProfileId: "prof-dev",
      autoAttachWorktrees: true,
      workflow: { atcGateThreshold: "p2", atcGateAction: "block" },
    });

    const exported = mergeHostIntoSyncExport(baseSnapshot(), settings, projects);
    expect(exported.settings.agentMcp).toBe(false);
    expect(exported.settings.mcpRoleProfile).toBe("abap-author");
    expect(exported.projectSettings).toHaveLength(1);
    expect(exported.projectSettings[0]?.profileId).toBe("prof-dev");
    expect(exported.digest).toHaveLength(64);

    const dir2 = tmpDir();
    const settings2 = createSapAdeSettingsPort({
      settingsPath: NodePath.join(dir2, "settings.json"),
    });
    const projects2 = createSapAdeProjectSettingsStore({
      filePath: NodePath.join(dir2, "project-settings.json"),
    });
    const coreRes: SapSyncImportResult = {
      schemaVersion: 1,
      dryRun: false,
      strategy: "merge",
      changed: false,
      revisionBefore: 1,
      revisionAfter: 2,
      digestBefore: "sha256:abc",
      digestAfter: "abc",
      applied: [],
      skipped: [],
      conflicts: [],
      summary: { appliedCount: 0, skippedCount: 0, conflictCount: 0 },
      snapshot: exported,
    };

    const dry = await mergeCoreAndHostSyncImport(
      coreRes,
      { settings: settings2, projectSettings: projects2 },
      { snapshot: exported, dryRun: true },
    );
    expect(dry.changed).toBe(true);
    expect(settings2.values.agentMcp).toBe(true);

    const applied = await mergeCoreAndHostSyncImport(
      coreRes,
      { settings: settings2, projectSettings: projects2 },
      { snapshot: exported },
    );
    expect(applied.changed).toBe(true);
    expect(applied.digestBefore).toBe("abc");
    expect(settings2.values.agentMcp).toBe(false);
    expect(projects2.get({ projectId: "proj-1" }).defaultProfileId).toBe("prof-dev");
  });

  it("filters internal projectSetting keys and normalizes sha256 prefixes", () => {
    expect(normalizeSapSyncDigest("sha256:sha256:deadbeef")).toBe("deadbeef");
    const filtered = filterInternalProjectSettings([
      { projectId: "projectsById" },
      { projectId: "_internal" },
      { projectId: "real-proj" },
    ]);
    expect(filtered.map((x) => x.projectId)).toEqual(["real-proj"]);
  });
});
