// oxlint-disable effecttsgo/node-builtin-import -- temp fixture directories in transport tracker bridge tests
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { SapAdeHostServicesShape } from "./hostServices.ts";
import { createSapAdeWorkspacePort } from "./ports/workspaceT3.ts";
import { createSapAdeProjectSettingsStore } from "./projectSettings.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";
import { createSapTransportTrackerBridge } from "./transportTrackerBridge.ts";

const dirs: string[] = [];
const tmpDir = () => {
  const d = makeTestTempDir("sap-tracker-");
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) NodeFS.rmSync(d, { recursive: true, force: true });
});

describe("transportTrackerBridge", () => {
  it("lists, inspects, creates transports, enforces read-only/non-DEV policy, and syncs open D transports only", async () => {
    const dir = tmpDir();
    const wtDir = NodePath.join(dir, "wt-1");
    NodeFS.mkdirSync(wtDir, { recursive: true });
    let role: "full" | "read-only" = "full";
    const calls: string[] = [];
    let attached = false;
    const bound = new Set<string>();
    const published: string[] = [];

    const bridge = createSapTransportTrackerBridge({
      goHost: {
        rpcManifest: [
          { method: "sap.transports.trackerScopes", access: "read-only" },
          { method: "sap.transports.search", access: "read-only" },
          { method: "sap.transports.inspect", access: "read-only" },
          { method: "sap.transports.trackerCreate", access: "operate" },
        ],
        settingsGetAll: async () => ({}),
        rpcCall: async (method, rawParams) => {
          calls.push(method);
          const p = (rawParams ?? {}) as Record<string, unknown>;
          if (method === "sap.transports.trackerScopes") {
            return {
              ok: true,
              data: {
                configured: true,
                scopes: [
                  {
                    scope: "s4d",
                    profileId: "prof-dev",
                    system: "S4D",
                    client: "100",
                    label: "S4D (100)",
                    user: "DEV",
                    env: "DEV",
                    writable: true,
                  },
                  {
                    scope: "s4q",
                    profileId: "prof-qas",
                    system: "S4Q",
                    client: "100",
                    label: "S4Q QAS",
                    user: "DEV",
                    env: "QAS",
                    writable: false,
                  },
                ],
              },
            };
          }
          if (method === "sap.transports.search") {
            return {
              ok: true,
              data: {
                viewer: "DEV",
                items: [
                  {
                    key: "S4DK900001",
                    title: "Open TR",
                    status: "D",
                    requestType: "K",
                    requestTypeLabel: "Workbench",
                    owner: "DEV",
                    targetSystem: "S4Q",
                    updatedAt: "2026-04-01T00:00:00Z",
                    createdAt: "2026-04-01T00:00:00Z",
                    taskCount: 1,
                    objectCount: 2,
                  },
                ],
                nextCursor: null,
              },
            };
          }
          if (method === "sap.transports.inspect") {
            const key = String(p.trkorr ?? p.key);
            if (key === "S4DK999999") return { ok: false, code: "not_found", error: "Not found" };
            return {
              ok: true,
              data: {
                key,
                title: "Demo TR",
                status: key === "S4DK900002" ? "R" : "D",
                requestType: "K",
                requestTypeLabel: "Workbench",
                owner: "DEV",
                targetSystem: "S4Q",
                updatedAt: "2026-04-01T00:00:00Z",
                createdAt: "2026-04-01T00:00:00Z",
                tasks: [],
                objects: [],
              },
            };
          }
          if (method === "sap.transports.trackerCreate") {
            return {
              ok: true,
              data: { key: "S4DK900010", title: String(p.title), status: "D", owner: "DEV" },
            };
          }
          if (method === "sap.context") {
            return { ok: true, data: { bound: attached, transports: [...bound] } };
          }
          if (method === "sap.attach") {
            attached = true;
            return { ok: true, data: { attached: true } };
          }
          if (method === "sap.bindTransport") {
            bound.add(String(p.number));
            return { ok: true, data: { bound: true } };
          }
          return { ok: false, code: "not_found", error: "unknown" };
        },
      },
      projectSettings: createSapAdeProjectSettingsStore({
        filePath: NodePath.join(dir, "ps.json"),
      }),
      workspace: createSapAdeWorkspacePort({
        projectStore: { list: async () => [{ id: "p1", title: "P1", workspaceRoot: dir }] },
        projectionStore: { listActiveThreads: async () => [] },
        git: { createWorktree: async () => ({ worktreePath: wtDir, branch: "main" }) },
        worktreesDir: dir,
      }),
      host: { listActiveThreads: () => Effect.succeed([]) } as unknown as SapAdeHostServicesShape,
      getRoleProfile: () => role,
      publish: (topic) => published.push(topic),
    });

    const scopes = await bridge.getScopes();
    expect(scopes.configured).toBe(true);
    expect(scopes.scopes[1]?.env).toBe("TEST");
    expect(scopes.scopes[1]?.label).toBe("S4Q TEST");

    const listed = await bridge.listTransports({
      scope: "s4d",
      state: "open",
      involvement: "all",
      sort: "updated",
      limit: 20,
    });
    expect(listed.items.map((i) => i.key)).toEqual(["S4DK900001"]);
    expect(await bridge.getTransport({ scope: "s4d", key: "S4DK999999" })).toBeNull();

    const created = await bridge.createTransport({ scope: "s4d", title: "New TR" });
    expect(created.key).toBe("S4DK900010");
    await expect(bridge.createTransport({ scope: "s4q", title: "Blocked" })).rejects.toThrow(
      /ENV_POLICY_DENIED/,
    );
    role = "read-only";
    await expect(bridge.createTransport({ scope: "s4d", title: "Blocked" })).rejects.toThrow(
      /ENV_POLICY_DENIED/,
    );
    role = "full";

    expect(
      await bridge.syncIssueTransportToSapWorkspace!({
        threadId: "t1",
        projectId: "p1",
        worktreePath: wtDir,
        scope: "s4d",
        transportNumber: "S4DK900002",
      }),
    ).toEqual({ status: "skipped_released" });
    expect(
      await bridge.syncIssueTransportToSapWorkspace!({
        threadId: "t1",
        projectId: "p1",
        worktreePath: wtDir,
        scope: "s4d",
        transportNumber: "S4DK900001",
      }),
    ).toEqual({ status: "bound", attachedProfileId: "prof-dev" });
    expect(
      await bridge.syncIssueTransportToSapWorkspace!({
        threadId: "t1",
        projectId: "p1",
        worktreePath: wtDir,
        scope: "s4d",
        transportNumber: "S4DK900001",
      }),
    ).toEqual({ status: "already_bound" });
    expect(published).toContain("sap.binding.changed");
    expect(calls).toContain("sap.transports.search");
  });
});
