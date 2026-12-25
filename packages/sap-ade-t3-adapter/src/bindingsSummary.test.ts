// oxlint-disable effecttsgo/node-builtin-import -- Uses Node crypto/fs/path to seed a real SQLite storage file.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@effect/vitest";

import {
  classifySapEnvironmentTone,
  collectSapBindingsSummary,
  enrichSapBindingsSummaryFromLocalDb,
  enrichSapBindingsSummaryWithStorage,
  normalizeSapBindingsSummaryMap,
  normalizeSapEnvironmentTone,
  transportMetaKey,
} from "./bindingsSummary.ts";
import { createSapAdeSettingsPort } from "./ports/settingsJson.ts";
import { createSapAdeSqliteStorage, type SapAdeSqliteStorage } from "./ports/storageSqlite.ts";
import { canonicalWorkspacePath, workspaceIdForPath } from "./ports/workspaceT3.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const tempDirs: string[] = [];

const makeDir = (prefix: string): string => {
  const dir = makeTestTempDir(prefix);
  tempDirs.push(dir);
  return dir;
};

const sha256 = (value: string): string =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");

afterAll(() => {
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("SAP ADE batch bindings summary", () => {
  let sharedStateDir = "";
  let sharedStorage!: SapAdeSqliteStorage;
  let sharedSettings!: ReturnType<typeof createSapAdeSettingsPort>;

  beforeAll(() => {
    sharedStateDir = makeDir("sap-ade-summary-state-");
    sharedStorage = createSapAdeSqliteStorage({
      dbPath: NodePath.join(sharedStateDir, "state.sqlite"),
    });
    sharedStorage.database.exec("PRAGMA synchronous = OFF");
    sharedSettings = createSapAdeSettingsPort({
      settingsPath: NodePath.join(sharedStateDir, "settings.json"),
    });
  });

  beforeEach(() => {
    sharedStorage.database.exec("DELETE FROM sap_ade_kv");
  });

  afterAll(() => {
    sharedStorage.close();
  });
  it("classifies dev, test, and prd environment tones and normalizes legacy qas", () => {
    expect(classifySapEnvironmentTone({ system: "DEV", label: "Development" })).toBe("dev");
    expect(classifySapEnvironmentTone({ system: "QAS", label: "Quality" })).toBe("test");
    expect(classifySapEnvironmentTone({ system: "S4T", label: "Тест стенд" })).toBe("test");
    expect(classifySapEnvironmentTone({ system: "PRD", label: "Production" })).toBe("prd");
    expect(classifySapEnvironmentTone({ system: "S4P", label: "Боевой прод" })).toBe("prd");

    expect(normalizeSapEnvironmentTone("qas")).toBe("test");
    expect(normalizeSapEnvironmentTone("TEST")).toBe("test");
    expect(normalizeSapEnvironmentTone("prd")).toBe("prd");
    expect(
      normalizeSapBindingsSummaryMap({
        "/wt/legacy": { workspaceId: "ws-1", environmentTone: "qas" },
        "/wt/dev": { workspaceId: "ws-2", environmentTone: "dev" },
      }),
    ).toEqual({
      "/wt/legacy": { workspaceId: "ws-1", environmentTone: "test" },
      "/wt/dev": { workspaceId: "ws-2", environmentTone: "dev" },
    });
  });

  it("aggregates bindings locally in under 10ms, computes collisions, and strips secrets", async () => {
    const wtA = canonicalWorkspacePath(makeDir("sap-ade-wt-a-"));
    const wtB = canonicalWorkspacePath(makeDir("sap-ade-wt-b-"));
    const wtPrd = canonicalWorkspacePath(makeDir("sap-ade-wt-prd-"));
    const wtDetached = canonicalWorkspacePath(makeDir("sap-ade-wt-detached-"));

    const idA = workspaceIdForPath(wtA);
    const idB = workspaceIdForPath(wtB);
    const idPrd = workspaceIdForPath(wtPrd);
    const idDetached = workspaceIdForPath(wtDetached);

    const storage = sharedStorage;
    const settings = sharedSettings;

    storage.database.exec("BEGIN");
    try {
      await storage.set("sap-settings", {
        schemaVersion: 1,
        revision: 1,
        profiles: [
          {
            id: "dev-100",
            label: "S4D Dev",
            system: "S4D",
            client: "100",
            baseUrl: "https://secret-sap-host.internal:8443/sap/bc/adt",
            username: "SECRET_USER",
            password: "SUPER_SECRET_PASSWORD",
            credentialKey: "sap-cred-dev-100",
            allowWrites: true,
          },
          {
            id: "prd-300",
            label: "S4P Production",
            system: "S4P",
            client: "300",
            baseUrl: "https://prd-secret.internal:8443/sap/bc/adt",
            readOnly: true,
            token: "SECRET_TOKEN_XYZ",
          },
        ],
      });

      await storage.set(`workspace-${sha256(idA)}`, {
        profile: {
          id: "dev-100",
          system: "S4D",
          client: "100",
          baseUrl: "https://secret-sap-host.internal:8443/sap/bc/adt",
        },
        transports: ["S4DK900101", "S4DK900102"],
        baselines: {
          "CLASS:ZCL_ORDER_CHECK": { transport: "S4DK900101", sha: "abc" },
          "PROG:ZREPORT_ALPHA": { transport: "S4DK900101", sha: "def" },
        },
        agentRequests: [
          { id: "req-1", state: "pending", name: "CLASS:ZCL_SHARED" },
          { id: "req-2", state: "confirmed", name: "CLASS:ZCL_DONE" },
        ],
        transportCreation: { requestId: "req-tr-new", text: "LT-42 New transport" },
      });

      await storage.set(transportMetaKey(idA), {
        S4DK900101: { description: "LT-1234 Fix order validation", status: "D", objectCount: 4 },
      });

      await storage.set(`sap-operations-v1-${sha256(idA)}`, {
        version: 1,
        plans: [
          {
            id: "plan-1",
            state: "pending",
            scope: { workspaceId: idA },
            target: { type: "CLAS", name: "ZCL_PENDING_OP" },
          },
          {
            id: "plan-2",
            state: "confirmed",
            scope: { workspaceId: idA },
            target: { type: "CLAS", name: "ZCL_CONFIRMED_OP" },
          },
        ],
      });

      await storage.set(`workspace-${sha256(idB)}`, {
        profile: {
          id: "dev-100",
          system: "S4D",
          client: "100",
          baseUrl: "https://secret-sap-host.internal:8443/sap/bc/adt/",
        },
        transports: ["S4DK900205"],
        baselines: {
          "CLASS:ZCL_ORDER_CHECK": { transport: "S4DK900205", sha: "xyz" },
          "CLASS:ZCL_SHARED": { transport: "S4DK900205", sha: "uvw" },
        },
      });

      await storage.set(`workspace-${sha256(idPrd)}`, {
        profile: {
          id: "prd-300",
          system: "S4P",
          client: "300",
          baseUrl: "https://prd-secret.internal:8443/sap/bc/adt",
        },
        transports: [],
      });

      await storage.set(`workspace-${sha256(idDetached)}`, {
        detached: true,
        profile: { id: "dev-100", system: "S4D", client: "100" },
      });
      storage.database.exec("COMMIT");
    } catch (error) {
      storage.database.exec("ROLLBACK");
      throw error;
    }

    const deps = {
      workspace: {
        listWorkspaces: async () => ({
          truncated: false,
          workspaces: [
            { id: idA, kind: "worktree" as const, path: wtA, hostId: "local", name: "WT A" },
            { id: idB, kind: "worktree" as const, path: wtB, hostId: "local", name: "WT B" },
            {
              id: idPrd,
              kind: "worktree" as const,
              path: wtPrd,
              hostId: "local",
              name: "WT PRD",
            },
            {
              id: idDetached,
              kind: "worktree" as const,
              path: wtDetached,
              hostId: "local",
              name: "Detached",
            },
          ],
        }),
      },
      settings,
      storage,
    };
    // Warm up JIT/SQLite prepared statements before measuring steady-state latency.
    await collectSapBindingsSummary(deps);
    // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- verifies local-only <10ms latency budget with zero sidecar spawns
    const startedAt = performance.now();
    const summary = await collectSapBindingsSummary(deps);
    // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- verifies local-only <10ms latency budget with zero sidecar spawns
    const elapsedMs = performance.now() - startedAt;

    expect(elapsedMs).toBeLessThan(10);
    expect(Object.keys(summary).sort()).toEqual([wtA, wtB, wtPrd].sort());
    expect(summary[wtDetached]).toBeUndefined();

    const a = summary[wtA]!;
    expect(a.workspaceId).toBe(idA);
    expect(a.profileId).toBe("dev-100");
    expect(a.profileLabel).toBe("S4D Dev");
    expect(a.systemId).toBe("S4D");
    expect(a.client).toBe("100");
    expect(a.environmentTone).toBe("dev");
    expect(a.readOnly).toBe(false);
    expect(a.transports).toEqual([
      {
        trkorr: "S4DK900101",
        status: "D",
        description: "LT-1234 Fix order validation",
        objectCount: 4,
        isPrimary: true,
      },
      {
        trkorr: "S4DK900102",
        status: "D",
        description: "",
        objectCount: 0,
        isPrimary: false,
      },
    ]);
    // 1 active agent request + 1 transportCreation + 1 pending operation plan = 3
    expect(a.pendingApprovals).toBe(3);
    expect(a.collisionCount).toBe(2);
    expect(a.collisionTargets).toEqual(["CLASS ZCL_ORDER_CHECK", "CLASS ZCL_SHARED"]);

    const prd = summary[wtPrd]!;
    expect(prd.environmentTone).toBe("prd");
    expect(prd.readOnly).toBe(true);
    expect(prd.collisionCount).toBe(0);

    // ADR-0005 secret hygiene: no URLs, credentials, or tokens anywhere in serialized payload.
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain("secret-sap-host");
    expect(serialized).not.toContain("SUPER_SECRET_PASSWORD");
    expect(serialized).not.toContain("SECRET_USER");
    expect(serialized).not.toContain("SECRET_TOKEN_XYZ");
    expect(serialized).not.toContain("baseUrl");
    expect(serialized).not.toContain("credentialKey");
  });

  it("extracts heldLocks/lockCount from local KV, preserves sidecar locks, and never creates state.sqlite", async () => {
    const stateDir = sharedStateDir;
    const wt = canonicalWorkspacePath(makeDir("sap-ade-locks-wt-"));
    const wsId = workspaceIdForPath(wt);

    // 1. When state.sqlite does not exist, enrichSapBindingsSummaryFromLocalDb is a read-only no-op and never creates it.
    const emptyDir = makeDir("sap-ade-no-sqlite-");
    const passthrough = await enrichSapBindingsSummaryFromLocalDb(
      {
        [wt]: {
          workspaceId: wsId,
          worktreePath: wt,
          environmentTone: "qas",
          lockCount: 2,
          heldLocks: ["CLAS ZCL_SIDECAR", "TABL ZORDER"],
        },
      },
      emptyDir,
    );
    expect(NodeFS.existsSync(NodePath.join(emptyDir, "state.sqlite"))).toBe(false);
    expect(passthrough).toEqual({
      [wt]: {
        workspaceId: wsId,
        worktreePath: wt,
        environmentTone: "test",
        lockCount: 2,
        heldLocks: ["CLAS ZCL_SIDECAR", "TABL ZORDER"],
      },
    });

    // 2. When local KV has locks in workspace record and unresolved operation plans, extract & distinguish from collisions.
    const storage = sharedStorage;
    const settings = sharedSettings;
    storage.database.exec("BEGIN");
    try {
      await storage.set("sap-settings", {
        profiles: [{ id: "dev-100", label: "S4D Dev", system: "S4D", client: "100" }],
      });
      await storage.set(`workspace-${sha256(wsId)}`, {
        profile: { id: "dev-100", system: "S4D", client: "100" },
        transports: ["S4DK900301"],
        locks: {
          "CLAS:ZCL_LOCKED_A": { active: true, handle: "LOCK-1" },
          "CLAS:ZCL_RELEASED": { active: false, released: true },
        },
        activeLocks: [{ type: "PROG", name: "ZREP_LOCKED_B", locked: true }],
        agentRequests: [
          { id: "req-lock", state: "pending", name: "TABL:ZTAB_LOCKED_C", lockHandle: "LH-9" },
          { id: "req-done", state: "confirmed", name: "TABL:ZTAB_DONE", lockHandle: "LH-OLD" },
        ],
      });
      await storage.set(`sap-operations-v1-${sha256(wsId)}`, {
        plans: [
          {
            id: "plan-pending",
            state: "pending",
            scope: { workspaceId: wsId },
            preview: { locks: ["INTF:ZIF_PREVIEW_LOCK"] },
            reconciliation: { locks: [{ object: "FUGR:ZFG_RECON_LOCK", state: "held" }] },
          },
          {
            id: "plan-confirmed",
            state: "confirmed",
            scope: { workspaceId: wsId },
            locks: ["CLAS:ZCL_IGNORED_CONFIRMED"],
          },
        ],
      });
      storage.database.exec("COMMIT");
    } catch (error) {
      storage.database.exec("ROLLBACK");
      throw error;
    }

    const collected = await collectSapBindingsSummary({
      workspace: {
        listWorkspaces: async () => ({
          truncated: false,
          workspaces: [{ id: wsId, kind: "worktree", path: wt, hostId: "local", name: "WT" }],
        }),
      },
      settings,
      storage,
    });

    const entry = collected[wt]!;
    expect(entry.collisionCount).toBe(0);
    expect(entry.lockCount).toBe(5);
    expect(entry.heldLocks).toEqual([
      "CLAS ZCL_LOCKED_A",
      "FUGR ZFG_RECON_LOCK",
      "INTF ZIF_PREVIEW_LOCK",
      "PROG ZREP_LOCKED_B",
      "TABL ZTAB_LOCKED_C",
    ]);

    // 3. enrichSapBindingsSummaryWithStorage & enrichSapBindingsSummaryFromLocalDb enrich sidecar summary missing lock fields.
    const baseSummary = {
      [wt]: {
        workspaceId: wsId,
        worktreePath: wt,
        profileId: "dev-100",
        profileLabel: "S4D Dev",
        systemId: "S4D",
        client: "100",
        environmentTone: "dev",
        readOnly: false,
        transports: [],
        pendingApprovals: 1,
        collisionCount: 0,
        collisionTargets: [],
      },
    };
    const enrichedFromStorage = (await enrichSapBindingsSummaryWithStorage(
      baseSummary,
      storage,
    )) as Record<string, { lockCount?: number; heldLocks?: string[] }>;
    expect(enrichedFromStorage[wt]?.lockCount).toBe(5);
    expect(enrichedFromStorage[wt]?.heldLocks).toEqual(entry.heldLocks);

    const enrichedFromDb = (await enrichSapBindingsSummaryFromLocalDb(
      baseSummary,
      stateDir,
    )) as Record<string, { lockCount?: number; heldLocks?: string[] }>;
    expect(enrichedFromDb[wt]?.lockCount).toBe(5);
    expect(enrichedFromDb[wt]?.heldLocks).toEqual(entry.heldLocks);
  });
});
