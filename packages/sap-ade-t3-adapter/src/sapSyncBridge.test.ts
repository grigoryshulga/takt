// oxlint-disable effecttsgo/node-builtin-import -- Adapter tests use temporary Node directories to verify file persistence.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { BugReportingConfig, SapPrWritingStyleConfig } from "@sap-ade/core/ports";
import { afterEach, describe, expect, it } from "@effect/vitest";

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

const LEGACY_TIER = ["Q", "A", "S"].join("");
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

function createEnv(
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
) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), `sap-sync-${name}-`));
  tempDirs.push(dir);
  const nativeSecrets = new Map<string, Uint8Array>();
  const nativeStore: SapAdeNativeSecretStore = {
    get: async (key) => nativeSecrets.get(key) ?? null,
    set: async (key, bytes) => (nativeSecrets.set(key, new Uint8Array(bytes)), true),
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
    profiles: new Map((initial.profiles ?? []).map((p) => [p.id, p])),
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
      const prev = state.profiles.get(profile.id);
      state.profiles.set(profile.id, {
        ...profile,
        environments: { ...prev?.environments, ...profile.environments },
      });
      return { revision: ++state.revision };
    },
    saveEnvironment: async (profileId, env, environment: SapSyncLandscapeEnvironment) => {
      const prev = state.profiles.get(profileId);
      if (prev)
        state.profiles.set(profileId, {
          ...prev,
          environments: { ...prev.environments, [env]: environment },
        });
      return { revision: ++state.revision };
    },
    saveGlobalAdapter: async (input) => {
      if (input.timeoutSeconds !== undefined) state.timeoutSeconds = input.timeoutSeconds;
      if (input.defaultGit !== undefined) state.defaultGit = input.defaultGit;
      if (input.bugReporting !== undefined) state.bugReporting = input.bugReporting;
      if (input.prWritingStyle !== undefined) state.prWritingStyle = input.prWritingStyle;
      return { revision: ++state.revision };
    },
  };
  const logs: Array<{ message: string; meta?: Record<string, unknown> }> = [];
  const bridge = createSapSyncBridge({
    settings,
    projectSettings,
    profiles: profileStore,
    secrets,
    syncStatePath: NodePath.join(dir, "sync-state.json"),
    now: initial.now ?? (() => "2026-12-14T10:00:00.000Z"),
    onLog: (message, meta) => logs.push({ message, ...(meta ? { meta } : {}) }),
  });
  return { dir, nativeSecrets, logs, state, settings, projectSettings, secrets, bridge };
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

const baseSettings = {
  agentMcp: true,
  timeoutSeconds: 45,
  mcpRoleProfile: "full" as const,
  mcpSpillThresholdBytes: 8192,
  defaultGit: null,
};

describe("sapSyncBridge", () => {
  it("synchronizes settings, profiles, and projectSettings while isolating secrets in ServerSecretStore", async () => {
    const ws = createEnv("ws", {
      revision: 3,
      timeoutSeconds: 60,
      agentMcp: true,
      mcpRoleProfile: "abap-author",
      defaultGit: { projectId: "proj-abap", baseBranch: "main" },
      profiles: [sampleProfile()],
    });
    const node = createEnv("node", { revision: 1, agentMcp: false, mcpRoleProfile: "read-only" });

    const secretPayload = JSON.stringify({ user: "DEVUSER", password: "SuperSecretPassword!987" });
    expect((await ws.secrets.set("profile:prof-erp-01", secretPayload)).ok).toBe(true);
    ws.projectSettings.set({
      projectId: "proj-abap",
      isSapRepository: true,
      defaultProfileId: "prof-erp-01",
      autoAttachWorktrees: true,
      workflow: { atcGateMode: "block", atcCheckVariant: "Z_SECURITY" },
    });

    const { forward } = await syncSapEnvironments(ws.bridge, node.bridge, {
      strategy: "prefer-incoming",
    });
    expect(forward.changed).toBe(true);
    expect(forward.revisionAfter).toBeGreaterThan(forward.revisionBefore);
    expect(node.state.profiles.get("prof-erp-01")?.environments.TEST?.system).toBe("TST01");
    expect(node.settings.values.mcpRoleProfile).toBe("abap-author");
    expect(node.projectSettings.get({ projectId: "proj-abap" }).defaultProfileId).toBe(
      "prof-erp-01",
    );

    assertNoPlaintextSecrets(forward.snapshot);
    assertNoPlaintextSecrets(forward);
    expect(JSON.stringify({ forward, ws: ws.logs, node: node.logs })).not.toContain(
      "SuperSecretPassword!987",
    );
    expect(node.nativeSecrets.size).toBe(0);
    expect(await ws.secrets.get("profile:prof-erp-01")).toBe(secretPayload);
  });

  it("produces deterministic digests, is idempotent, supports dryRun, and enforces expectedRevision", async () => {
    const a = createEnv("a", {
      revision: 4,
      profiles: [
        sampleProfile({ id: "prof-b", label: "Beta" }),
        sampleProfile({ id: "prof-a", label: "Alpha" }),
      ],
    });
    const b = createEnv("b", {
      revision: 2,
      profiles: [
        sampleProfile({ id: "prof-a", label: "Alpha" }),
        sampleProfile({ id: "prof-b", label: "Beta" }),
      ],
    });
    const expA = await a.bridge.exportSnapshot();
    const expB = await b.bridge.exportSnapshot();
    expect(expA.snapshot.digest).toBe(expB.snapshot.digest);
    expect(expA.snapshot.profiles.map((p) => p.id)).toEqual(["prof-a", "prof-b"]);

    const idemp = await b.bridge.importSnapshot({ snapshot: expA.snapshot });
    expect(idemp.changed).toBe(false);
    expect(idemp.digestBefore).toBe(idemp.digestAfter);

    await expect(
      b.bridge.importSnapshot({ snapshot: expA.snapshot, expectedRevision: 99 }),
    ).rejects.toThrow(/Revision conflict/u);

    const src = createEnv("dry-src", {
      agentMcp: false,
      timeoutSeconds: 90,
      profiles: [sampleProfile({ label: "Updated" })],
    });
    const dst = createEnv("dry-dst", {
      agentMcp: true,
      timeoutSeconds: 45,
      profiles: [sampleProfile({ label: "Original" })],
    });
    const preview = await dst.bridge.importSnapshot({
      snapshot: (await src.bridge.exportSnapshot()).snapshot,
      strategy: "prefer-incoming",
      dryRun: true,
    });
    expect(preview.dryRun).toBe(true);
    expect(preview.changed).toBe(true);
    expect(dst.settings.values.agentMcp).toBe(true);
    expect(dst.state.profiles.get("prof-erp-01")?.label).toBe("Original");
  });

  it("handles merge, prefer-local, and prefer-incoming conflict strategies", async () => {
    const older = createEnv("older", {
      profiles: [sampleProfile({ label: "Older", updatedAt: "2026-12-14T08:00:00.000Z" })],
      now: () => "2026-12-14T08:00:00.000Z",
    });
    const newer = createEnv("newer", {
      profiles: [sampleProfile({ label: "Newer", updatedAt: "2026-12-14T11:00:00.000Z" })],
      now: () => "2026-12-14T11:00:00.000Z",
    });
    const snap = (await older.bridge.exportSnapshot()).snapshot;

    const mergeRes = await newer.bridge.importSnapshot({
      snapshot: snap,
      strategy: "merge",
      dryRun: true,
    });
    expect(mergeRes.snapshot.profiles[0]?.label).toBe("Newer");
    expect(mergeRes.conflicts).toContainEqual(
      expect.objectContaining({
        scope: "profile",
        field: "label",
        resolution: "kept_local",
        reason: "local_newer",
      }),
    );

    const localRes = await newer.bridge.importSnapshot({
      snapshot: {
        ...snap,
        profiles: [sampleProfile({ label: "BrandNew", updatedAt: "2026-12-14T15:00:00.000Z" })],
      },
      strategy: "prefer-local",
      dryRun: true,
    });
    expect(localRes.snapshot.profiles[0]?.label).toBe("Newer");
    expect(localRes.conflicts).toContainEqual(
      expect.objectContaining({ resolution: "kept_local", reason: "strategy_prefer_local" }),
    );

    const incRes = await newer.bridge.importSnapshot({
      snapshot: snap,
      strategy: "prefer-incoming",
    });
    expect(incRes.changed).toBe(true);
    expect(newer.state.profiles.get("prof-erp-01")?.label).toBe("Older");
  });

  it("normalizes legacy tier keys to TEST and rejects plaintext secrets", async () => {
    const target = createEnv("sec");
    const legacySnap = {
      schemaVersion: 1 as const,
      revision: 1,
      updatedAt: "2026-12-14T09:00:00.000Z",
      digest: "legacy",
      settings: baseSettings,
      profiles: [
        {
          id: "prof-legacy",
          label: "Legacy",
          system: "DEV01",
          client: "100",
          baseUrl: "https://sap.example.invalid:8443",
          defaultEnv: LEGACY_TIER,
          git: null,
          environments: {
            DEV: {
              env: "DEV",
              system: "DEV01",
              client: "100",
              baseUrl: "https://sap.example.invalid:8443",
              enabled: true,
            },
            [LEGACY_TIER]: {
              env: LEGACY_TIER,
              system: "TST01",
              client: "200",
              baseUrl: "https://sap.example.invalid:8444",
              enabled: true,
            },
          },
        },
      ],
      projectSettings: [
        { projectId: "proj-legacy", profileId: "prof-legacy", defaultEnv: LEGACY_TIER },
      ],
    } as unknown as SapSyncSnapshot;

    const imported = await target.bridge.importSnapshot({ snapshot: legacySnap });
    const prof = imported.snapshot.profiles.find((p) => p.id === "prof-legacy");
    expect(prof?.defaultEnv).toBe("TEST");
    expect(prof?.environments.TEST?.env).toBe("TEST");
    expect(JSON.stringify(imported.snapshot)).not.toContain(`"${LEGACY_TIER}"`);

    const badBase = {
      schemaVersion: 1 as const,
      revision: 1,
      updatedAt: "2026-12-14T09:00:00.000Z",
      settings: baseSettings,
      profiles: [{ ...sampleProfile(), password: "leaked-password" }],
      projectSettings: [],
    };
    const malicious = {
      ...badBase,
      digest: computeSapSyncDigest(badBase),
    } as unknown as SapSyncSnapshot;
    expect(containsPlaintextSecretKeys(malicious)).toContain("profiles[0].password");
    await expect(target.bridge.importSnapshot({ snapshot: malicious })).rejects.toThrow(
      /Plaintext secret fields are forbidden/u,
    );
  });

  it("merges core + host imports, filters internal/service keys, and strips sha256 prefixes", async () => {
    expect(isInternalProjectSettingId("projectsById")).toBe(true);
    expect(isInternalProjectSettingId("_internal")).toBe(true);
    expect(isInternalProjectSettingId("proj-demo")).toBe(false);
    expect(isServiceSyncKey("__global__")).toBe(true);
    expect(isServiceSyncKey("executable")).toBe(true);
    expect(isServiceSyncKey("proj-real")).toBe(false);
    expect(normalizeSyncDigest("sha256:sha256:a1b2")).toBe("sha256:a1b2");
    expect(normalizeSapSyncDigest("sha256:sha256:abcdef012345")).toBe("abcdef012345");
    expect(
      filterInternalProjectSettings([
        { projectId: "projectsById" },
        { projectId: "detachedWorkspaces" },
        { projectId: "proj-demo", profileId: "prof-demo-01" },
      ]),
    ).toEqual([{ projectId: "proj-demo", profileId: "prof-demo-01" }]);
    expect(
      Object.keys(
        normalizeSapSyncGlobalSettings({
          agentMcp: true,
          timeoutSeconds: 60,
          mcpRoleProfile: "full",
          executable: "/opt/bin/sidecar",
          allowUnprotectedFileSecrets: true,
        }),
      ),
    ).toEqual([
      "agentMcp",
      "timeoutSeconds",
      "mcpRoleProfile",
      "mcpSpillThresholdBytes",
      "defaultGit",
    ]);
    expect(
      sanitizeSapSyncPolicies({ __meta__: {}, executable: "/x", DEV: { allowWrites: true } }),
    ).toEqual({
      DEV: { allowWrites: true },
    });

    const host = createEnv("merge-host", { revision: 2, agentMcp: true, mcpRoleProfile: "full" });
    host.projectSettings.set({
      projectId: "__global__",
      isSapRepository: true,
      defaultProfileId: "p1",
      autoAttachWorktrees: false,
    });
    host.projectSettings.set({
      projectId: "proj-real",
      isSapRepository: true,
      defaultProfileId: "p1",
      autoAttachWorktrees: true,
    });
    const exported = await host.bridge.exportSnapshot({ includeProjectSettings: true });
    expect(exported.snapshot.digest).not.toContain("sha256:");
    expect(exported.snapshot.projectSettings.map((e) => e.projectId)).toEqual(["proj-real"]);

    const sanitized = sanitizeSapSyncSnapshot({
      schemaVersion: 1,
      revision: 2,
      updatedAt: "2026-12-14T13:00:00.000Z",
      digest: "sha256:sha256:deadbeef",
      _internalFlag: true,
      settings: baseSettings,
      profiles: [],
      projectSettings: [{ projectId: "projectsById" }, { projectId: "proj-demo" }],
    } as unknown as SapSyncSnapshot);
    expect(sanitized.digest).toBe("sha256:deadbeef");
    expect("_internalFlag" in sanitized).toBe(false);
    expect(sanitized.projectSettings).toEqual([{ projectId: "proj-demo" }]);

    const coreSnapBase = {
      schemaVersion: 1 as const,
      revision: 3,
      updatedAt: "2026-12-14T12:00:00.000Z",
      settings: { ...baseSettings, timeoutSeconds: 60 },
      profiles: [sampleProfile({ id: "prof-core-01" })],
      projectSettings: [],
    };
    const coreResult: SapSyncImportResult = {
      schemaVersion: 1,
      dryRun: false,
      strategy: "prefer-incoming",
      changed: true,
      revisionBefore: 2,
      revisionAfter: 3,
      digestBefore: "sha256:sha256:000000000000",
      digestAfter: computeSapSyncDigest(coreSnapBase),
      applied: [{ scope: "profile", id: "prof-core-01", action: "created" }],
      skipped: [{ scope: "settings", id: "global", reason: "unchanged" }],
      conflicts: [],
      summary: { appliedCount: 1, skippedCount: 1, conflictCount: 0 },
      snapshot: { ...coreSnapBase, digest: computeSapSyncDigest(coreSnapBase) },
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
        snapshot: {
          ...coreResult.snapshot,
          settings: { ...baseSettings, agentMcp: false, mcpRoleProfile: "abap-author" },
          projectSettings: [
            { projectId: "proj-host-01", profileId: "prof-core-01", atcGateMode: "block" },
          ],
        },
        strategy: "prefer-incoming",
        dryRun: false,
      },
    );
    expect(host.settings.values.agentMcp).toBe(false);
    expect(host.projectSettings.get({ projectId: "proj-host-01" }).defaultProfileId).toBe(
      "prof-core-01",
    );
    expect(merged.digestBefore).toBe("000000000000");
    expect(merged.digestAfter).toBe(merged.snapshot.digest);
    expect(merged.snapshot.digest).toBe(computeSapSyncDigest(merged.snapshot));
    expect(merged.summary.appliedCount).toBe(merged.applied.length);
  });

  it("round-trips flexible ATC threshold/action, bugReporting, and prWritingStyle with secret redaction", async () => {
    const src = createEnv("rt-src", {
      revision: 3,
      bugReporting: {
        mode: "consent",
        gitlabHost: "https://user:supersecret@gitlab.example.com/group",
        gitlabProject: "/team/takt/",
      },
      prWritingStyle: { mode: "custom", customInstructions: "Use concise PR summaries." },
      profiles: [
        sampleProfile({
          id: "prof-erp-01",
          atcGateMode: "block",
          atcGateThreshold: "p2",
          atcGateAction: "block",
        }),
      ],
    });
    src.projectSettings.set({
      projectId: "proj-erp",
      workspaceRoot: src.dir,
      isSapRepository: true,
      defaultProfileId: "prof-erp-01",
      autoAttachWorktrees: true,
      workflow: { atcGateThreshold: "p2", atcGateAction: "warn", atcCheckVariant: "Z_STRICT" },
      prWritingStyle: { mode: "custom", customInstructions: "Include CTS section." },
    });
    src.projectSettings.set({
      projectId: "proj-off",
      workspaceRoot: NodePath.join(src.dir, "off"),
      isSapRepository: true,
      defaultProfileId: "prof-erp-01",
      autoAttachWorktrees: false,
      workflow: { atcGateThreshold: "off", atcGateAction: "block" },
    });

    const exported = await src.bridge.exportSnapshot({ includeProjectSettings: true });
    expect(exported.snapshot.settings.bugReporting).toEqual({
      mode: "consent",
      gitlabHost: "gitlab.example.com",
      gitlabProject: "team/takt",
    });
    expect(JSON.stringify(exported.snapshot)).not.toContain("supersecret");

    const dst = createEnv("rt-dst", {
      bugReporting: { mode: "off" },
      prWritingStyle: { mode: "inherit", customInstructions: "" },
    });
    const dryRun = await dst.bridge.importSnapshot({
      snapshot: exported.snapshot,
      strategy: "prefer-incoming",
      dryRun: true,
    });
    expect(dryRun.conflicts).toContainEqual(
      expect.objectContaining({ scope: "settings", field: "prWritingStyle" }),
    );
    expect(dst.state.prWritingStyle?.mode).toBe("inherit");

    await dst.bridge.importSnapshot({ snapshot: exported.snapshot, strategy: "prefer-incoming" });
    expect(dst.state.profiles.get("prof-erp-01")).toMatchObject({
      atcGateThreshold: "p2",
      atcGateAction: "block",
    });
    expect(dst.projectSettings.get({ projectId: "proj-erp" }).workflow).toMatchObject({
      atcGateThreshold: "p2",
      atcGateAction: "warn",
      atcCheckVariant: "Z_STRICT",
    });
    expect(dst.projectSettings.get({ projectId: "proj-off" }).workflow).toMatchObject({
      atcGateThreshold: "off",
      atcGateAction: "block",
      atcGateMode: "off",
    });
    expect(dst.state.bugReporting).toEqual({
      mode: "consent",
      gitlabHost: "gitlab.example.com",
      gitlabProject: "team/takt",
    });
    expect(dst.projectSettings.get({ projectId: "proj-erp" }).prWritingStyle).toEqual({
      mode: "custom",
      customInstructions: "Include CTS section.",
    });

    // Legacy-only atcGateMode migrates to p3/warn
    const legacyDst = createEnv("legacy-atc");
    const legacyImp = await legacyDst.bridge.importSnapshot({
      snapshot: {
        ...exported.snapshot,
        profiles: [{ ...sampleProfile({ id: "p-leg" }), atcGateMode: "warn" }],
        projectSettings: [{ projectId: "proj-leg", profileId: "p-leg", atcGateMode: "warn" }],
      },
      strategy: "prefer-incoming",
    });
    expect(legacyImp.snapshot.profiles[0]).toMatchObject({
      atcGateThreshold: "p3",
      atcGateAction: "warn",
    });

    // Secret in prWritingStyle is rejected on import and redacted on disk extraction
    await expect(
      dst.bridge.importSnapshot({
        snapshot: {
          ...exported.snapshot,
          settings: {
            ...exported.snapshot.settings,
            prWritingStyle: {
              mode: "custom",
              customInstructions: "Authorization: Bearer super_secret_999",
            },
          },
        },
        strategy: "prefer-incoming",
      }),
    ).rejects.toThrow(/Plaintext secret fields are forbidden/i);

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
    expect(extracted.prWritingStyle?.customInstructions).toContain("[redacted]");
    expect(extracted.prWritingStyle?.customInstructions).not.toContain("raw_disk_secret_123");
  });
});
