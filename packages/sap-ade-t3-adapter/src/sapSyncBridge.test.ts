// oxlint-disable effecttsgo/node-builtin-import -- Adapter tests use temporary Node directories to verify file persistence.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "@effect/vitest";

import type { BugReportingConfig, SapPrWritingStyleConfig } from "@sap-ade/core/ports";
import { createSapAdeSecretStore, type SapAdeNativeSecretStore } from "./ports/secretStore.ts";
import { createSapAdeSettingsPort } from "./ports/settingsJson.ts";
import { createSapAdeProjectSettingsStore } from "./projectSettings.ts";
import {
  assertNoPlaintextSecrets,
  computeSapSyncDigest,
  containsPlaintextSecretKeys,
  createSapSyncBridge,
  extractSanitizedProfilesFromSettingsPayload,
  filterInternalProjectSettings,
  isInternalProjectSettingId,
  isServiceSyncKey,
  mergeCoreAndHostSyncImport,
  normalizeSapSyncDigest,
  normalizeSapSyncGlobalSettings,
  normalizeSyncDigest,
  sanitizeSapSyncPolicies,
  sanitizeSapSyncSnapshot,
  syncSapEnvironments,
  type SapSyncImportResult,
  type SapSyncLandscapeEnvironment,
  type SapSyncProfile,
  type SapSyncProfileStore,
  type SapSyncSnapshot,
} from "./sapSyncBridge.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  }
});

interface TestEnvironmentHarness {
  readonly name: string;
  readonly dir: string;
  readonly nativeSecrets: Map<string, Uint8Array>;
  readonly logs: Array<{ readonly message: string; readonly meta?: Record<string, unknown> }>;
  readonly state: {
    revision: number;
    timeoutSeconds: number;
    defaultGit: { readonly projectId: string; readonly baseBranch: string } | null;
    bugReporting?: BugReportingConfig;
    prWritingStyle?: SapPrWritingStyleConfig;
    profiles: Map<string, SapSyncProfile>;
  };
  readonly settings: ReturnType<typeof createSapAdeSettingsPort>;
  readonly projectSettings: ReturnType<typeof createSapAdeProjectSettingsStore>;
  readonly secrets: ReturnType<typeof createSapAdeSecretStore>;
  readonly bridge: ReturnType<typeof createSapSyncBridge>;
}

function createEnvironmentHarness(
  name: string,
  initial: {
    readonly revision?: number;
    readonly timeoutSeconds?: number;
    readonly agentMcp?: boolean;
    readonly mcpRoleProfile?: "full" | "read-only" | "abap-author" | "cts-ops";
    readonly defaultGit?: { readonly projectId: string; readonly baseBranch: string } | null;
    readonly bugReporting?: BugReportingConfig;
    readonly prWritingStyle?: SapPrWritingStyleConfig;
    readonly profiles?: readonly SapSyncProfile[];
    readonly now?: () => string;
  } = {},
): TestEnvironmentHarness {
  const dir = makeTempDir(`sap-sync-${name}-`);
  const nativeSecrets = new Map<string, Uint8Array>();
  const nativeStore: SapAdeNativeSecretStore = {
    get: async (key) => nativeSecrets.get(key) ?? null,
    set: async (key, bytes) => {
      nativeSecrets.set(key, new Uint8Array(bytes));
      return true;
    },
    remove: async (key) => nativeSecrets.delete(key),
    isAvailable: async () => true,
  };
  const secrets = createSapAdeSecretStore({ serverSecretStore: nativeStore });

  const settings = createSapAdeSettingsPort({
    settingsPath: NodePath.join(dir, "settings.json"),
    defaults: {
      agentMcp: initial.agentMcp ?? true,
      mcpRoleProfile: initial.mcpRoleProfile ?? "full",
    },
  });

  const projectSettings = createSapAdeProjectSettingsStore({
    filePath: NodePath.join(dir, "project-settings.json"),
  });

  const state = {
    revision: initial.revision ?? 1,
    timeoutSeconds: initial.timeoutSeconds ?? 45,
    defaultGit: initial.defaultGit ?? null,
    ...(initial.bugReporting !== undefined ? { bugReporting: initial.bugReporting } : {}),
    ...(initial.prWritingStyle !== undefined ? { prWritingStyle: initial.prWritingStyle } : {}),
    profiles: new Map((initial.profiles ?? []).map((profile) => [profile.id, profile])),
  };

  const profileStore: SapSyncProfileStore = {
    loadState: async () => ({
      revision: state.revision,
      timeoutSeconds: state.timeoutSeconds,
      defaultGit: state.defaultGit,
      ...(state.bugReporting !== undefined ? { bugReporting: state.bugReporting } : {}),
      ...(state.prWritingStyle !== undefined ? { prWritingStyle: state.prWritingStyle } : {}),
      profiles: [...state.profiles.values()],
    }),
    saveProfile: async (profile) => {
      const existing = state.profiles.get(profile.id);
      state.profiles.set(profile.id, {
        ...profile,
        environments: {
          ...existing?.environments,
          ...profile.environments,
        },
      });
      state.revision += 1;
      return { revision: state.revision };
    },
    saveEnvironment: async (profileId, env, environment: SapSyncLandscapeEnvironment) => {
      const existing = state.profiles.get(profileId);
      if (existing !== undefined) {
        state.profiles.set(profileId, {
          ...existing,
          environments: {
            ...existing.environments,
            [env]: environment,
          },
        });
      }
      state.revision += 1;
      return { revision: state.revision };
    },
    saveGlobalAdapter: async (input) => {
      if (input.timeoutSeconds !== undefined) state.timeoutSeconds = input.timeoutSeconds;
      if (input.defaultGit !== undefined) state.defaultGit = input.defaultGit;
      if (input.bugReporting !== undefined) state.bugReporting = input.bugReporting;
      if (input.prWritingStyle !== undefined) state.prWritingStyle = input.prWritingStyle;
      state.revision += 1;
      return { revision: state.revision };
    },
  };

  const logs: Array<{ readonly message: string; readonly meta?: Record<string, unknown> }> = [];
  const bridge = createSapSyncBridge({
    settings,
    projectSettings,
    profiles: profileStore,
    secrets,
    syncStatePath: NodePath.join(dir, "sync-state.json"),
    now: initial.now ?? (() => "2026-12-14T10:00:00.000Z"),
    onLog: (message, meta) => {
      logs.push({ message, ...(meta !== undefined ? { meta } : {}) });
    },
  });

  return {
    name,
    dir,
    nativeSecrets,
    logs,
    state,
    settings,
    projectSettings,
    secrets,
    bridge,
  };
}

const sampleProfile = (overrides: Partial<SapSyncProfile> = {}): SapSyncProfile => ({
  id: "prof-erp-01",
  label: "ERP Landscape",
  system: "DEV01",
  client: "100",
  baseUrl: "https://sap.example.invalid:8443",
  defaultEnv: "DEV",
  allowedNamespaces: ["ZTAKT_", "Z_"],
  git: { projectId: "proj-abap", baseBranch: "main" },
  architecturePath: "sap-architecture.json",
  atcGateMode: "block",
  defaultCheckVariant: "Z_DEFAULT",
  updatedAt: "2026-12-14T09:00:00.000Z",
  secretRef: { mode: "stored", refId: "profile:prof-erp-01" },
  environments: {
    DEV: {
      env: "DEV",
      system: "DEV01",
      client: "100",
      baseUrl: "https://sap.example.invalid:8443",
      enabled: true,
      secretRef: { mode: "stored", refId: "profile:prof-erp-01:DEV" },
    },
    TEST: {
      env: "TEST",
      system: "TST01",
      client: "200",
      baseUrl: "https://sap.example.invalid:8444",
      enabled: true,
      secretRef: { mode: "stored", refId: "profile:prof-erp-01:TEST" },
    },
    PRD: {
      env: "PRD",
      system: "PRD01",
      client: "300",
      baseUrl: "https://sap.example.invalid:8445",
      enabled: true,
      secretRef: { mode: "stored", refId: "profile:prof-erp-01:PRD" },
    },
  },
  ...overrides,
});

describe("sapSyncBridge", () => {
  it("synchronizes settings, profiles, and project settings between workstation and build-node while keeping secrets isolated in ServerSecretStore", async () => {
    const workstation = createEnvironmentHarness("workstation", {
      revision: 3,
      timeoutSeconds: 60,
      agentMcp: true,
      mcpRoleProfile: "abap-author",
      defaultGit: { projectId: "proj-abap", baseBranch: "main" },
      profiles: [sampleProfile()],
    });
    const buildNode = createEnvironmentHarness("build-node", {
      revision: 1,
      timeoutSeconds: 45,
      agentMcp: false,
      mcpRoleProfile: "read-only",
      profiles: [],
    });

    // Store real credentials only in workstation's ServerSecretStore.
    const secretPayload = JSON.stringify({
      user: "DEVUSER",
      password: "SuperSecretPassword!987",
    });
    const stored = await workstation.secrets.set("profile:prof-erp-01", secretPayload);
    expect(stored.ok).toBe(true);

    workstation.projectSettings.set({
      projectId: "proj-abap",
      isSapRepository: true,
      defaultProfileId: "prof-erp-01",
      autoAttachWorktrees: true,
      workflow: {
        atcGateMode: "block",
        atcCheckVariant: "Z_SECURITY",
        architectureRulesPath: "sap-architecture.json",
      },
    });

    const { forward } = await syncSapEnvironments(workstation.bridge, buildNode.bridge, {
      strategy: "prefer-incoming",
    });

    expect(forward.changed).toBe(true);
    expect(forward.dryRun).toBe(false);
    expect(forward.summary.appliedCount).toBeGreaterThan(0);
    expect(forward.revisionAfter).toBeGreaterThan(forward.revisionBefore);

    // Verify build-node received profile, environments, settings, and project settings.
    const syncedProfile = buildNode.state.profiles.get("prof-erp-01");
    expect(syncedProfile).toBeDefined();
    expect(syncedProfile?.system).toBe("DEV01");
    expect(syncedProfile?.environments.TEST?.system).toBe("TST01");
    expect(syncedProfile?.environments.PRD?.system).toBe("PRD01");
    expect(buildNode.settings.values.agentMcp).toBe(true);
    expect(buildNode.settings.values.mcpRoleProfile).toBe("abap-author");
    expect(buildNode.projectSettings.get({ projectId: "proj-abap" }).defaultProfileId).toBe(
      "prof-erp-01",
    );

    // Verify 0 plaintext secrets leaked into snapshot, result, logs, or build-node secret store.
    assertNoPlaintextSecrets(forward.snapshot);
    assertNoPlaintextSecrets(forward);
    const serializedAll = JSON.stringify({
      forward,
      workstationLogs: workstation.logs,
      buildNodeLogs: buildNode.logs,
    });
    expect(serializedAll).not.toContain("SuperSecretPassword!987");
    expect(buildNode.nativeSecrets.size).toBe(0);
    expect(workstation.nativeSecrets.size).toBe(1);
    expect(await workstation.secrets.get("profile:prof-erp-01")).toBe(secretPayload);
  });

  it("produces deterministic digests and is idempotent on repeated imports", async () => {
    const workstation = createEnvironmentHarness("workstation", {
      profiles: [
        sampleProfile({ id: "prof-b", label: "Beta", system: "DEV01" }),
        sampleProfile({ id: "prof-a", label: "Alpha", system: "DEV01" }),
      ],
    });
    const buildNode = createEnvironmentHarness("build-node", {
      profiles: [
        sampleProfile({ id: "prof-a", label: "Alpha", system: "DEV01" }),
        sampleProfile({ id: "prof-b", label: "Beta", system: "DEV01" }),
      ],
    });

    const expA = await workstation.bridge.exportSnapshot();
    const expB = await buildNode.bridge.exportSnapshot();

    expect(expA.snapshot.digest).toBe(expB.snapshot.digest);
    expect(expA.snapshot.profiles.map((p) => p.id)).toEqual(["prof-a", "prof-b"]);

    const firstImport = await buildNode.bridge.importSnapshot({ snapshot: expA.snapshot });
    expect(firstImport.changed).toBe(false);
    expect(firstImport.summary.appliedCount).toBe(0);
    expect(firstImport.summary.conflictCount).toBe(0);
    expect(firstImport.revisionBefore).toBe(firstImport.revisionAfter);
    expect(firstImport.digestBefore).toBe(firstImport.digestAfter);
  });

  it("supports dryRun: true without mutating local settings, profiles, or projectSettings", async () => {
    const workstation = createEnvironmentHarness("workstation", {
      agentMcp: false,
      timeoutSeconds: 90,
      profiles: [sampleProfile({ label: "Updated Label" })],
    });
    const buildNode = createEnvironmentHarness("build-node", {
      agentMcp: true,
      timeoutSeconds: 45,
      profiles: [sampleProfile({ label: "Original Label" })],
    });

    const exported = await workstation.bridge.exportSnapshot();
    const preview = await buildNode.bridge.importSnapshot({
      snapshot: exported.snapshot,
      strategy: "prefer-incoming",
      dryRun: true,
    });

    expect(preview.dryRun).toBe(true);
    expect(preview.changed).toBe(true);
    expect(preview.summary.appliedCount).toBeGreaterThan(0);
    expect(preview.summary.conflictCount).toBeGreaterThan(0);
    expect(preview.digestAfter).not.toBe(preview.digestBefore);

    // Local state must remain completely untouched after dryRun.
    expect(buildNode.settings.values.agentMcp).toBe(true);
    expect(buildNode.state.timeoutSeconds).toBe(45);
    expect(buildNode.state.profiles.get("prof-erp-01")?.label).toBe("Original Label");
  });

  it("handles merge, prefer-incoming, and prefer-local strategies with structured conflict reports", async () => {
    const olderIncoming = createEnvironmentHarness("workstation", {
      profiles: [
        sampleProfile({
          label: "Incoming Older Label",
          updatedAt: "2026-12-14T08:00:00.000Z",
        }),
      ],
      now: () => "2026-12-14T08:00:00.000Z",
    });
    const newerLocal = createEnvironmentHarness("build-node", {
      profiles: [
        sampleProfile({
          label: "Local Newer Label",
          updatedAt: "2026-12-14T11:00:00.000Z",
        }),
      ],
      now: () => "2026-12-14T11:00:00.000Z",
    });

    const incomingSnap = (await olderIncoming.bridge.exportSnapshot()).snapshot;

    // 1. merge: local is newer -> keeps local and records conflict.
    const mergePreview = await newerLocal.bridge.importSnapshot({
      snapshot: incomingSnap,
      strategy: "merge",
      dryRun: true,
    });
    expect(mergePreview.conflicts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scope: "profile",
          id: "prof-erp-01",
          field: "label",
          resolution: "kept_local",
          reason: "local_newer",
        }),
      ]),
    );
    expect(mergePreview.snapshot.profiles[0]?.label).toBe("Local Newer Label");

    // 2. prefer-local: always keeps local even if incoming is newer.
    const preferLocalPreview = await newerLocal.bridge.importSnapshot({
      snapshot: {
        ...incomingSnap,
        profiles: [
          sampleProfile({
            label: "Incoming Brand New Label",
            updatedAt: "2026-12-14T15:00:00.000Z",
          }),
        ],
      },
      strategy: "prefer-local",
      dryRun: true,
    });
    expect(preferLocalPreview.conflicts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scope: "profile",
          id: "prof-erp-01",
          field: "label",
          resolution: "kept_local",
          reason: "strategy_prefer_local",
        }),
      ]),
    );
    expect(preferLocalPreview.snapshot.profiles[0]?.label).toBe("Local Newer Label");

    // 3. prefer-incoming: overwrites local even when incoming is older.
    const preferIncomingResult = await newerLocal.bridge.importSnapshot({
      snapshot: incomingSnap,
      strategy: "prefer-incoming",
      dryRun: false,
    });
    expect(preferIncomingResult.changed).toBe(true);
    expect(preferIncomingResult.conflicts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scope: "profile",
          id: "prof-erp-01",
          field: "label",
          resolution: "applied_incoming",
          reason: "strategy_prefer_incoming",
        }),
      ]),
    );
    expect(newerLocal.state.profiles.get("prof-erp-01")?.label).toBe("Incoming Older Label");
  });

  it("enforces expectedRevision and rejects stale imports", async () => {
    const workstation = createEnvironmentHarness("workstation", { revision: 4 });
    const buildNode = createEnvironmentHarness("build-node", { revision: 2 });
    const exported = await workstation.bridge.exportSnapshot();

    await expect(
      buildNode.bridge.importSnapshot({
        snapshot: exported.snapshot,
        expectedRevision: 99,
      }),
    ).rejects.toThrow(/Revision conflict/u);
  });

  it("normalizes legacy QAS environment keys to TEST on incoming snapshots and never emits QAS", async () => {
    const target = createEnvironmentHarness("build-node", { profiles: [] });
    const legacySnapshot = {
      schemaVersion: 1 as const,
      revision: 1,
      updatedAt: "2026-12-14T09:00:00.000Z",
      digest: "legacy",
      settings: {
        agentMcp: true,
        timeoutSeconds: 45,
        mcpRoleProfile: "full" as const,
        mcpSpillThresholdBytes: 8192,
        defaultGit: null,
      },
      profiles: [
        {
          id: "prof-legacy",
          label: "Legacy Profile",
          system: "DEV01",
          client: "100",
          baseUrl: "https://sap.example.invalid:8443",
          defaultEnv: "QAS",
          git: null,
          environments: {
            DEV: {
              env: "DEV",
              system: "DEV01",
              client: "100",
              baseUrl: "https://sap.example.invalid:8443",
              enabled: true,
            },
            QAS: {
              env: "QAS",
              system: "TST01",
              client: "200",
              baseUrl: "https://sap.example.invalid:8444",
              enabled: true,
            },
          },
        },
      ],
      projectSettings: [
        {
          projectId: "proj-legacy",
          profileId: "prof-legacy",
          defaultEnv: "QAS",
        },
      ],
    } as unknown as SapSyncSnapshot;

    const result = await target.bridge.importSnapshot({ snapshot: legacySnapshot });
    expect(result.changed).toBe(true);
    const importedProfile = result.snapshot.profiles.find((p) => p.id === "prof-legacy");
    expect(importedProfile?.defaultEnv).toBe("TEST");
    expect(importedProfile?.environments.TEST?.system).toBe("TST01");
    expect(importedProfile?.environments.TEST?.env).toBe("TEST");
    expect(JSON.stringify(result.snapshot)).not.toContain('"QAS"');
  });

  it("rejects incoming snapshots containing any plaintext secret fields", async () => {
    const target = createEnvironmentHarness("build-node");
    const base = {
      schemaVersion: 1 as const,
      revision: 1,
      updatedAt: "2026-12-14T09:00:00.000Z",
      settings: {
        agentMcp: true,
        timeoutSeconds: 45,
        mcpRoleProfile: "full" as const,
        mcpSpillThresholdBytes: 8192,
        defaultGit: null,
      },
      profiles: [
        {
          ...sampleProfile(),
          password: "leaked-password",
        },
      ],
      projectSettings: [],
    };
    const maliciousSnapshot = {
      ...base,
      digest: computeSapSyncDigest(base),
    } as unknown as SapSyncSnapshot;

    expect(containsPlaintextSecretKeys(maliciousSnapshot)).toContain("profiles[0].password");
    await expect(target.bridge.importSnapshot({ snapshot: maliciousSnapshot })).rejects.toThrow(
      /Plaintext secret fields are forbidden/u,
    );
  });

  it("merges host-owned settings and projectSettings onto core import result with consistent digest and summary", async () => {
    const host = createEnvironmentHarness("build-node", {
      revision: 2,
      agentMcp: true,
      mcpRoleProfile: "full",
    });

    const incomingProfile = sampleProfile({ id: "prof-core-01", label: "Core Profile" });
    const coreSnapshotBase = {
      schemaVersion: 1 as const,
      revision: 3,
      updatedAt: "2026-12-14T12:00:00.000Z",
      settings: {
        agentMcp: true,
        timeoutSeconds: 60,
        mcpRoleProfile: "full" as const,
        mcpSpillThresholdBytes: 8192,
        defaultGit: null,
      },
      profiles: [incomingProfile],
      projectSettings: [],
    };
    const coreResult: SapSyncImportResult = {
      schemaVersion: 1,
      dryRun: false,
      strategy: "prefer-incoming",
      changed: true,
      revisionBefore: 2,
      revisionAfter: 3,
      digestBefore: "000000000000",
      digestAfter: computeSapSyncDigest(coreSnapshotBase),
      applied: [{ scope: "profile", id: "prof-core-01", action: "created" }],
      skipped: [{ scope: "settings", id: "global", reason: "unchanged" }],
      conflicts: [],
      summary: { appliedCount: 1, skippedCount: 1, conflictCount: 0 },
      snapshot: {
        ...coreSnapshotBase,
        digest: computeSapSyncDigest(coreSnapshotBase),
      },
    };

    const incomingSnapshot: SapSyncSnapshot = {
      ...coreResult.snapshot,
      settings: {
        agentMcp: false,
        timeoutSeconds: 60,
        mcpRoleProfile: "abap-author",
        mcpSpillThresholdBytes: 16384,
        defaultGit: null,
      },
      projectSettings: [
        {
          projectId: "proj-host-01",
          profileId: "prof-core-01",
          atcGateMode: "block",
          defaultCheckVariant: "Z_SECURITY",
        },
      ],
    };

    const merged = await mergeCoreAndHostSyncImport(
      coreResult,
      {
        settings: host.settings,
        projectSettings: host.projectSettings,
        secrets: host.secrets,
        syncStatePath: NodePath.join(host.dir, "sync-state.json"),
      },
      {
        snapshot: incomingSnapshot,
        strategy: "prefer-incoming",
        dryRun: false,
      },
    );

    // Host-owned stores updated without touching profiles store.
    expect(host.settings.values.agentMcp).toBe(false);
    expect(host.settings.values.mcpRoleProfile).toBe("abap-author");
    expect(host.projectSettings.get({ projectId: "proj-host-01" }).defaultProfileId).toBe(
      "prof-core-01",
    );
    expect(host.state.profiles.size).toBe(0);

    // Combined digest and summary stay strictly consistent.
    expect(merged.digestAfter).toBe(merged.snapshot.digest);
    expect(merged.snapshot.digest).toBe(computeSapSyncDigest(merged.snapshot));
    expect(merged.snapshot.profiles).toHaveLength(1);
    expect(merged.snapshot.projectSettings).toHaveLength(1);
    expect(merged.applied.map((a) => `${a.scope}:${a.id}`)).toEqual(
      expect.arrayContaining([
        "profile:prof-core-01",
        "settings:global",
        "projectSetting:proj-host-01",
      ]),
    );
    expect(merged.skipped.some((s) => s.scope === "settings" && s.id === "global")).toBe(false);
    expect(merged.summary).toEqual({
      appliedCount: merged.applied.length,
      skippedCount: merged.skipped.length,
      conflictCount: merged.conflicts.length,
    });
    expect(merged.summary.conflictCount).toBeGreaterThan(0);
  });

  it("filters internal project-settings keys and normalizes duplicate sha256 prefixes across sanitize, import, and core-host merge", async () => {
    expect(isInternalProjectSettingId("projectsById")).toBe(true);
    expect(isInternalProjectSettingId("projectsByRoot")).toBe(true);
    expect(isInternalProjectSettingId("detachedWorkspaces")).toBe(true);
    expect(isInternalProjectSettingId("schemaVersion")).toBe(true);
    expect(isInternalProjectSettingId("_internal")).toBe(true);
    expect(isInternalProjectSettingId("$meta")).toBe(true);
    expect(isInternalProjectSettingId("proj-demo")).toBe(false);

    expect(normalizeSyncDigest("a1b2c3d4e5f6")).toBe("a1b2c3d4e5f6");
    expect(normalizeSyncDigest("sha256:a1b2c3d4e5f6")).toBe("sha256:a1b2c3d4e5f6");
    expect(normalizeSyncDigest("sha256:sha256:a1b2c3d4e5f6")).toBe("sha256:a1b2c3d4e5f6");

    const filtered = filterInternalProjectSettings([
      { projectId: "projectsById" },
      { projectId: "projectsByRoot" },
      { projectId: "detachedWorkspaces" },
      { projectId: "schemaVersion" },
      { projectId: "_internal" },
      { projectId: "proj-demo", profileId: "prof-demo-01" },
    ]);
    expect(filtered).toEqual([{ projectId: "proj-demo", profileId: "prof-demo-01" }]);

    const host = createEnvironmentHarness("workstation", { revision: 1 });
    const incomingSnapshot = {
      schemaVersion: 1 as const,
      revision: 2,
      updatedAt: "2026-12-14T13:00:00.000Z",
      digest: "sha256:sha256:a1b2c3d4e5f60718293a4b5c6d7e8f90",
      _internalFlag: true,
      settings: {
        agentMcp: true,
        timeoutSeconds: 60,
        mcpRoleProfile: "full" as const,
        mcpSpillThresholdBytes: 8192,
        defaultGit: null,
      },
      profiles: [],
      projectSettings: [
        { projectId: "projectsById" },
        { projectId: "projectsByRoot" },
        { projectId: "detachedWorkspaces" },
        { projectId: "schemaVersion" },
        { projectId: "_internal" },
        { projectId: "proj-demo", profileId: "prof-demo-01" },
      ],
    } as unknown as SapSyncSnapshot;

    const sanitized = sanitizeSapSyncSnapshot(incomingSnapshot);
    expect(sanitized.digest).toBe("sha256:a1b2c3d4e5f60718293a4b5c6d7e8f90");
    expect("_internalFlag" in sanitized).toBe(false);
    expect(sanitized.projectSettings).toEqual([
      { projectId: "proj-demo", profileId: "prof-demo-01" },
    ]);

    const imported = await host.bridge.importSnapshot({
      snapshot: incomingSnapshot,
      strategy: "prefer-incoming",
      dryRun: false,
    });
    expect(imported.snapshot.projectSettings.map((item) => item.projectId)).toEqual(["proj-demo"]);
    expect(imported.snapshot.digest).toBe(computeSapSyncDigest(imported.snapshot));

    const emptyHost = createEnvironmentHarness("build-node", { revision: 1 });
    const coreFallbackResult: SapSyncImportResult = {
      schemaVersion: 1,
      dryRun: false,
      strategy: "prefer-incoming",
      changed: true,
      revisionBefore: 1,
      revisionAfter: 2,
      digestBefore: "000000000000",
      digestAfter: "111111111111",
      applied: [],
      skipped: [],
      conflicts: [],
      summary: { appliedCount: 0, skippedCount: 0, conflictCount: 0 },
      snapshot: {
        schemaVersion: 1,
        revision: 2,
        updatedAt: "2026-12-14T13:05:00.000Z",
        digest: "sha256:sha256:deadbeef",
        settings: {
          agentMcp: true,
          timeoutSeconds: 60,
          mcpRoleProfile: "full",
          mcpSpillThresholdBytes: 8192,
          defaultGit: null,
        },
        profiles: [],
        projectSettings: [
          { projectId: "projectsById" },
          { projectId: "projectsByRoot" },
          { projectId: "detachedWorkspaces" },
          { projectId: "_internal" },
          { projectId: "proj-core-real", profileId: "prof-core-01" },
        ],
      },
    };

    const merged = await mergeCoreAndHostSyncImport(
      coreFallbackResult,
      {
        settings: emptyHost.settings,
        projectSettings: emptyHost.projectSettings,
        secrets: emptyHost.secrets,
        syncStatePath: NodePath.join(emptyHost.dir, "sync-state.json"),
      },
      {
        snapshot: {
          ...coreFallbackResult.snapshot,
          projectSettings: [],
        },
        strategy: "prefer-incoming",
        dryRun: false,
      },
    );
    expect(merged.snapshot.projectSettings).toEqual([
      { projectId: "proj-core-real", profileId: "prof-core-01" },
    ]);
    expect(merged.snapshot.digest).toBe(computeSapSyncDigest(merged.snapshot));
    expect(merged.digestAfter).toBe(merged.snapshot.digest);
  });

  it("omits service keys (__global__, executable, allowUnprotectedFileSecrets) and strips sha256: prefix on export/merge (takt #64)", async () => {
    const host = createEnvironmentHarness("dev-host", {
      revision: 2,
      agentMcp: true,
      mcpRoleProfile: "full",
    });

    // Write both a service __global__ entry and a real project entry to project-settings.json.
    host.projectSettings.set({
      projectId: "__global__",
      isSapRepository: true,
      defaultProfileId: "prof-erp-01",
      autoAttachWorktrees: false,
      workflow: { atcGateMode: "block" },
    });
    host.projectSettings.set({
      projectId: "proj-real-erp",
      isSapRepository: true,
      defaultProfileId: "prof-erp-01",
      autoAttachWorktrees: true,
      workflow: { atcGateMode: "warn" },
    });

    const exported = await host.bridge.exportSnapshot({
      includeProjectSettings: true,
      includePolicies: true,
    });
    expect(exported.snapshot.digest).not.toContain("sha256:");
    expect(exported.snapshot.projectSettings.map((entry) => entry.projectId)).toEqual([
      "proj-real-erp",
    ]);
    expect(Object.keys(exported.snapshot.settings)).not.toContain("executable");
    expect(Object.keys(exported.snapshot.settings)).not.toContain("allowUnprotectedFileSecrets");

    expect(normalizeSapSyncDigest("sha256:abcdef012345")).toBe("abcdef012345");
    expect(normalizeSapSyncDigest("sha256:sha256:abcdef012345")).toBe("abcdef012345");
    expect(isServiceSyncKey("__global__")).toBe(true);
    expect(isServiceSyncKey("executable")).toBe(true);
    expect(isServiceSyncKey("proj-real-erp")).toBe(false);

    const sanitizedSettings = normalizeSapSyncGlobalSettings({
      agentMcp: true,
      timeoutSeconds: 60,
      mcpRoleProfile: "full",
      executable: "/opt/bin/sidecar",
      allowUnprotectedFileSecrets: true,
      __internal__: "drop-me",
    });
    expect(Object.keys(sanitizedSettings)).toEqual([
      "agentMcp",
      "timeoutSeconds",
      "mcpRoleProfile",
      "mcpSpillThresholdBytes",
      "defaultGit",
    ]);

    const sanitizedPolicies = sanitizeSapSyncPolicies({
      __meta__: { internal: true },
      executable: "/opt/bin/sidecar",
      DEV: { allowWrites: true },
    });
    expect(sanitizedPolicies).toEqual({ DEV: { allowWrites: true } });

    const coreSnapshotBase = {
      schemaVersion: 1 as const,
      revision: 3,
      updatedAt: "2026-12-14T12:00:00.000Z",
      settings: {
        agentMcp: true,
        timeoutSeconds: 45,
        mcpRoleProfile: "full" as const,
        mcpSpillThresholdBytes: 8192,
        defaultGit: null,
        executable: "/local/path/sidecar",
      } as unknown as SapSyncSnapshot["settings"],
      profiles: [],
      projectSettings: [{ projectId: "__global__", atcGateMode: "block" as const }],
    };

    const merged = await mergeCoreAndHostSyncImport(
      {
        schemaVersion: 1,
        dryRun: true,
        strategy: "prefer-incoming",
        changed: false,
        revisionBefore: 2,
        revisionAfter: 2,
        digestBefore: "sha256:sha256:112233445566",
        digestAfter: "sha256:112233445566",
        applied: [],
        skipped: [],
        conflicts: [],
        summary: { appliedCount: 0, skippedCount: 0, conflictCount: 0 },
        snapshot: {
          ...coreSnapshotBase,
          digest: "sha256:112233445566",
        },
      },
      {
        settings: host.settings,
        projectSettings: host.projectSettings,
        secrets: host.secrets,
        syncStatePath: NodePath.join(host.dir, "sync-state.json"),
      },
      {
        snapshot: exported.snapshot,
        strategy: "prefer-incoming",
        dryRun: true,
      },
    );

    expect(merged.digestBefore).toBe("112233445566");
    expect(merged.digestAfter).not.toContain("sha256:");
    expect(merged.snapshot.digest).not.toContain("sha256:");
    expect(Object.keys(merged.snapshot.settings)).not.toContain("executable");
    expect(merged.snapshot.projectSettings.map((entry) => entry.projectId)).toEqual([
      "proj-real-erp",
    ]);
  });

  it("round-trips flexible ATC threshold/action across export, import, legacy snapshots, and profile save", async () => {
    const source = createEnvironmentHarness("workstation", {
      revision: 3,
      profiles: [
        sampleProfile({
          id: "prof-erp-01",
          atcGateMode: "block",
          atcGateThreshold: "p2",
          atcGateAction: "block",
        }),
      ],
    });
    source.projectSettings.set({
      projectId: "proj-erp",
      workspaceRoot: source.dir,
      isSapRepository: true,
      defaultProfileId: "prof-erp-01",
      autoAttachWorktrees: true,
      workflow: {
        atcGateThreshold: "p2",
        atcGateAction: "warn",
        atcCheckVariant: "Z_STRICT",
      },
    });
    source.projectSettings.set({
      projectId: "proj-off-warn",
      workspaceRoot: NodePath.join(source.dir, "off-warn"),
      isSapRepository: true,
      defaultProfileId: "prof-erp-01",
      autoAttachWorktrees: false,
      workflow: {
        atcGateThreshold: "off",
        atcGateAction: "warn",
      },
    });
    source.projectSettings.set({
      projectId: "proj-off-block",
      workspaceRoot: NodePath.join(source.dir, "off"),
      isSapRepository: true,
      defaultProfileId: "prof-erp-01",
      autoAttachWorktrees: false,
      workflow: {
        atcGateThreshold: "off",
        atcGateAction: "block",
      },
    });

    const exported = await source.bridge.exportSnapshot({ includeProjectSettings: true });
    const exportedProfile = exported.snapshot.profiles.find((p) => p.id === "prof-erp-01");
    expect(exportedProfile?.atcGateThreshold).toBe("p2");
    expect(exportedProfile?.atcGateAction).toBe("block");
    expect(exportedProfile?.atcGateMode).toBe("block");

    const exportedErp = exported.snapshot.projectSettings.find((p) => p.projectId === "proj-erp");
    expect(exportedErp?.atcGateThreshold).toBe("p2");
    expect(exportedErp?.atcGateAction).toBe("warn");
    expect(exportedErp?.atcGateMode).toBe("warn");

    const exportedOff = exported.snapshot.projectSettings.find(
      (p) => p.projectId === "proj-off-block",
    );
    expect(exportedOff?.atcGateThreshold).toBe("off");
    expect(exportedOff?.atcGateAction).toBe("block");
    expect(exportedOff?.atcGateMode).toBeUndefined();

    const target = createEnvironmentHarness("build-node", { profiles: [] });
    const imported = await target.bridge.importSnapshot({
      snapshot: exported.snapshot,
      strategy: "prefer-incoming",
    });
    expect(imported.changed).toBe(true);
    expect(target.state.profiles.get("prof-erp-01")).toMatchObject({
      atcGateThreshold: "p2",
      atcGateAction: "block",
      atcGateMode: "block",
    });
    expect(target.projectSettings.get({ projectId: "proj-erp" }).workflow).toMatchObject({
      atcGateThreshold: "p2",
      atcGateAction: "warn",
      atcGateMode: "warn",
      atcCheckVariant: "Z_STRICT",
    });
    expect(target.projectSettings.get({ projectId: "proj-off-block" }).workflow).toMatchObject({
      atcGateThreshold: "off",
      atcGateAction: "block",
      atcGateMode: "off",
    });
    expect(target.projectSettings.get({ projectId: "proj-off-warn" }).workflow).toMatchObject({
      atcGateThreshold: "off",
      atcGateAction: "warn",
      atcGateMode: "off",
    });

    // Legacy-only snapshot (only atcGateMode: "warn") migrates to p3/warn on import.
    const legacyTarget = createEnvironmentHarness("legacy-target", { profiles: [] });
    const legacySnapshot: SapSyncSnapshot = {
      ...exported.snapshot,
      profiles: [
        {
          ...sampleProfile({ id: "prof-legacy-atc" }),
          atcGateMode: "warn",
        },
      ],
      projectSettings: [
        {
          projectId: "proj-legacy-atc",
          profileId: "prof-legacy-atc",
          atcGateMode: "warn",
        },
      ],
    };
    const legacyImport = await legacyTarget.bridge.importSnapshot({
      snapshot: legacySnapshot,
      strategy: "prefer-incoming",
    });
    expect(legacyImport.snapshot.profiles[0]).toMatchObject({
      atcGateThreshold: "p3",
      atcGateAction: "warn",
      atcGateMode: "warn",
    });
    expect(
      legacyTarget.projectSettings.get({ projectId: "proj-legacy-atc" }).workflow,
    ).toMatchObject({
      atcGateThreshold: "p3",
      atcGateAction: "warn",
      atcGateMode: "warn",
    });
  });

  it("round-trips bugReporting (mode, gitlabHost, gitlabProject) across Settings Sync without secrets or userinfo", async () => {
    const source = createEnvironmentHarness("source-bug-report", {
      bugReporting: {
        mode: "consent",
        gitlabHost: "https://user:supersecret@gitlab.example.com/group",
        gitlabProject: "/team/takt/",
      },
    });
    const exported = await source.bridge.exportSnapshot();
    expect(exported.snapshot.settings.bugReporting).toEqual({
      mode: "consent",
      gitlabHost: "gitlab.example.com",
      gitlabProject: "team/takt",
    });
    expect(JSON.stringify(exported.snapshot)).not.toContain("supersecret");

    const digestConsent = exported.snapshot.digest;
    const digestAuto = computeSapSyncDigest({
      ...exported.snapshot,
      settings: {
        ...exported.snapshot.settings,
        bugReporting: {
          mode: "auto",
          gitlabHost: "gitlab.example.com",
          gitlabProject: "team/takt",
        },
      },
    });
    expect(digestAuto).not.toBe(digestConsent);

    const target = createEnvironmentHarness("target-bug-report", {
      bugReporting: { mode: "off" },
    });
    const imported = await target.bridge.importSnapshot({
      snapshot: exported.snapshot,
      strategy: "prefer-incoming",
    });
    expect(imported.changed).toBe(true);
    expect(imported.snapshot.settings.bugReporting).toEqual({
      mode: "consent",
      gitlabHost: "gitlab.example.com",
      gitlabProject: "team/takt",
    });
    expect(target.state.bugReporting).toEqual({
      mode: "consent",
      gitlabHost: "gitlab.example.com",
      gitlabProject: "team/takt",
    });
  });

  it("round-trips global and per-project prWritingStyle with conflict detection, dryRun, digest, and secret protection", async () => {
    const source = createEnvironmentHarness("source-pr-style", {
      prWritingStyle: {
        mode: "custom",
        customInstructions: "Use concise Russian PR summaries.",
      },
    });
    source.projectSettings.set({
      projectId: "proj-pr-style",
      workspaceRoot: source.dir,
      isSapRepository: true,
      defaultProfileId: "prof-dev",
      autoAttachWorktrees: true,
      prWritingStyle: {
        mode: "custom",
        customInstructions: "Include CTS transport section.",
      },
    });

    const exported = await source.bridge.exportSnapshot({ includeProjectSettings: true });
    expect(exported.snapshot.settings.prWritingStyle).toEqual({
      mode: "custom",
      customInstructions: "Use concise Russian PR summaries.",
    });
    expect(
      exported.snapshot.projectSettings.find((p) => p.projectId === "proj-pr-style")
        ?.prWritingStyle,
    ).toEqual({
      mode: "custom",
      customInstructions: "Include CTS transport section.",
    });

    const digestCustom = exported.snapshot.digest;
    const digestInherit = computeSapSyncDigest({
      ...exported.snapshot,
      settings: {
        ...exported.snapshot.settings,
        prWritingStyle: { mode: "inherit", customInstructions: "" },
      },
    });
    expect(digestInherit).not.toBe(digestCustom);

    const target = createEnvironmentHarness("target-pr-style", {
      prWritingStyle: { mode: "inherit", customInstructions: "" },
    });
    target.projectSettings.set({
      projectId: "proj-pr-style",
      workspaceRoot: target.dir,
      isSapRepository: true,
      defaultProfileId: "prof-dev",
      autoAttachWorktrees: true,
      prWritingStyle: { mode: "inherit", customInstructions: "" },
    });

    // Dry-run reports conflicts without mutating target state.
    const dryRun = await target.bridge.importSnapshot({
      snapshot: exported.snapshot,
      strategy: "prefer-incoming",
      dryRun: true,
    });
    expect(dryRun.changed).toBe(true);
    expect(dryRun.conflicts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scope: "settings", field: "prWritingStyle" }),
        expect.objectContaining({
          scope: "projectSetting",
          id: "proj-pr-style",
          field: "prWritingStyle",
        }),
      ]),
    );
    expect(target.state.prWritingStyle).toEqual({ mode: "inherit", customInstructions: "" });

    // Real import applies both global and per-project prWritingStyle.
    const imported = await target.bridge.importSnapshot({
      snapshot: exported.snapshot,
      strategy: "prefer-incoming",
    });
    expect(imported.changed).toBe(true);
    expect(target.state.prWritingStyle).toEqual({
      mode: "custom",
      customInstructions: "Use concise Russian PR summaries.",
    });
    expect(target.projectSettings.get({ projectId: "proj-pr-style" }).prWritingStyle).toEqual({
      mode: "custom",
      customInstructions: "Include CTS transport section.",
    });

    // Incoming snapshot with embedded secret in prWritingStyle must be rejected.
    const maliciousSnapshot: SapSyncSnapshot = {
      ...exported.snapshot,
      settings: {
        ...exported.snapshot.settings,
        prWritingStyle: {
          mode: "custom",
          customInstructions: "Authorization: Bearer super_secret_token_999",
        },
      },
    };
    await expect(
      target.bridge.importSnapshot({
        snapshot: maliciousSnapshot,
        strategy: "prefer-incoming",
      }),
    ).rejects.toThrow(/Plaintext secret fields are forbidden/i);

    // Raw settings payload with embedded secret is redacted during extraction.
    const extracted = extractSanitizedProfilesFromSettingsPayload({
      revision: 4,
      timeoutSeconds: 45,
      defaultGit: null,
      prWritingStyle: {
        mode: "custom",
        customInstructions: "Authorization: Bearer raw_disk_secret_123",
      },
      profiles: [],
    });
    expect(extracted.prWritingStyle?.customInstructions).not.toContain("raw_disk_secret_123");
    expect(extracted.prWritingStyle?.customInstructions).toContain("[redacted]");
  });
});
