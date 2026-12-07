// @effect-diagnostics nodeBuiltinImport:off -- Uses Node crypto/fs/path to seed a real SQLite storage file.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

import {
  classifySapEnvironmentTone,
  collectSapBindingsSummary,
  transportMetaKey,
} from "./bindingsSummary.ts";
import { createSapAdeSettingsPort } from "./ports/settingsJson.ts";
import { createSapAdeSqliteStorage } from "./ports/storageSqlite.ts";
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

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("SAP ADE batch bindings summary", () => {
  it("classifies dev, qas, and prd environment tones", () => {
    expect(classifySapEnvironmentTone({ system: "DEV", label: "Development" })).toBe("dev");
    expect(classifySapEnvironmentTone({ system: "QAS", label: "Quality" })).toBe("qas");
    expect(classifySapEnvironmentTone({ system: "S4T", label: "Тест стенд" })).toBe("qas");
    expect(classifySapEnvironmentTone({ system: "PRD", label: "Production" })).toBe("prd");
    expect(classifySapEnvironmentTone({ system: "S4P", label: "Боевой прод" })).toBe("prd");
  });

  it("aggregates bindings locally in under 10ms, computes collisions & receipts, and strips secrets", async () => {
    const stateDir = makeDir("sap-ade-summary-state-");
    const wtA = canonicalWorkspacePath(makeDir("sap-ade-wt-a-"));
    const wtB = canonicalWorkspacePath(makeDir("sap-ade-wt-b-"));
    const wtPrd = canonicalWorkspacePath(makeDir("sap-ade-wt-prd-"));
    const wtDetached = canonicalWorkspacePath(makeDir("sap-ade-wt-detached-"));

    const idA = workspaceIdForPath(wtA);
    const idB = workspaceIdForPath(wtB);
    const idPrd = workspaceIdForPath(wtPrd);
    const idDetached = workspaceIdForPath(wtDetached);

    const storage = createSapAdeSqliteStorage({ dbPath: NodePath.join(stateDir, "state.sqlite") });
    const settings = createSapAdeSettingsPort({
      settingsPath: NodePath.join(stateDir, "settings.json"),
    });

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

      await storage.set(`sap-task-outcome-${sha256(JSON.stringify(idA))}`, {
        id: sha256(JSON.stringify(idA)),
        workspaceId: idA,
        issue: "LT-1234",
        closedAt: "2026-12-07T06:00:00.000Z",
        outcomes: [
          { object: "CLAS ZCL_ORDER_CHECK", transport: "S4DK900101" },
          { object: "PROG ZREPORT_ALPHA", transport: "S4DK900101" },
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
      expect(a.lastReceiptSummary).toEqual({
        confirmedAt: "2026-12-07T06:00:00.000Z",
        jiraKey: "LT-1234",
        transport: "S4DK900101",
        objectCount: 2,
      });

      const prd = summary[wtPrd]!;
      expect(prd.environmentTone).toBe("prd");
      expect(prd.readOnly).toBe(true);
      expect(prd.collisionCount).toBe(0);
      expect(prd.lastReceiptSummary).toBeNull();

      // ADR-0005 secret hygiene: no URLs, credentials, or tokens anywhere in serialized payload.
      const serialized = JSON.stringify(summary);
      expect(serialized).not.toContain("secret-sap-host");
      expect(serialized).not.toContain("SUPER_SECRET_PASSWORD");
      expect(serialized).not.toContain("SECRET_USER");
      expect(serialized).not.toContain("SECRET_TOKEN_XYZ");
      expect(serialized).not.toContain("baseUrl");
      expect(serialized).not.toContain("credentialKey");
    } finally {
      storage.close();
    }
  });
});
