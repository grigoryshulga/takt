// oxlint-disable effecttsgo/node-builtin-import -- Uses temporary directory for project settings fixture.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { SapAdeMcpRoleProfile } from "@sap-ade/core/ports";
import { afterEach, describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";

import type { SapAdeHostServicesShape } from "./hostServices.ts";
import { createSapAdeProjectSettingsStore } from "./projectSettings.ts";
import { createSapTransportTrackerBridge } from "./transportTrackerBridge.ts";
import {
  canonicalWorkspacePath,
  workspaceIdForPath,
  type SapAdeWorkspacePort,
} from "./ports/workspaceT3.ts";

const tempDirs: Array<string> = [];

const makeTempDir = (): string => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sap-transport-bridge-"));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

const stubHost = (): SapAdeHostServicesShape =>
  ({
    listActiveThreads: () => Effect.succeed([]),
    listProjects: () => Effect.succeed([]),
  }) as unknown as SapAdeHostServicesShape;

const stubWorkspace = (
  worktrees: ReadonlyArray<{ id: string; path: string; projectId: string }>,
): SapAdeWorkspacePort =>
  ({
    listWorkspaces: async () => ({
      workspaces: worktrees.map((wt) => ({
        id: wt.id,
        kind: "worktree" as const,
        path: wt.path,
        hostId: "local",
        projectId: wt.projectId,
        name: "wt",
        displayName: "wt",
        branch: "main",
      })),
      truncated: false,
    }),
    registerPendingWorktree: () => undefined,
  }) as unknown as SapAdeWorkspacePort;

describe("createSapTransportTrackerBridge", () => {
  it("falls back to sap.settings, sap.transportOptions, and sap.transport when tracker RPCs return not_found", async () => {
    const dir = makeTempDir();
    const projectSettings = createSapAdeProjectSettingsStore({
      filePath: NodePath.join(dir, "project-settings.json"),
    });
    projectSettings.set({
      projectId: "proj-sap",
      workspaceRoot: dir,
      isSapRepository: true,
      defaultProfileId: "prof-erp-dev",
      autoAttachWorktrees: true,
    });

    const calledMethods: Array<string> = [];
    const bridge = createSapTransportTrackerBridge({
      goHost: {
        rpcManifest: [
          { method: "sap.settings", access: "read-only" },
          { method: "sap.transportOptions", access: "read-only" },
          { method: "sap.transport", access: "read-only" },
        ],
        settingsGetAll: async () => ({}),
        rpcCall: async (method, params) => {
          calledMethods.push(method);
          if (method.startsWith("sap.transports.tracker")) {
            return { ok: false, code: "not_found", error: `Unknown RPC: ${method}` };
          }
          if (method === "sap.settings") {
            return {
              ok: true,
              data: {
                profiles: [
                  {
                    id: "prof-erp-dev",
                    system: "erp-dev-100",
                    client: "100",
                    label: "ERP DEV 100",
                    user: "GSHULGA",
                  },
                  {
                    id: "prof-erp-prd",
                    system: "erp-prd-100",
                    client: "100",
                    label: "ERP PRD 100",
                    user: "GSHULGA",
                  },
                ],
              },
            };
          }
          if (method === "sap.transportOptions") {
            const p = params as { status?: string };
            return {
              ok: true,
              data: {
                transports:
                  p.status === "R"
                    ? [
                        {
                          number: "RD0K900002",
                          text: "Released order fix",
                          status: "R",
                          owner: "GSHULGA",
                          updatedAt: "2026-10-02T00:00:00Z",
                        },
                      ]
                    : [
                        {
                          number: "RD0K900001",
                          text: "Open pricing fix",
                          status: "D",
                          owner: "GSHULGA",
                          updatedAt: "2026-10-03T00:00:00Z",
                        },
                      ],
              },
            };
          }
          if (method === "sap.transport") {
            return {
              ok: true,
              data: {
                number: "RD0K900001",
                text: "Open pricing fix",
                status: "D",
                owner: "GSHULGA",
                objects: [{ pgmid: "R3TR", object: "CLAS", objName: "ZCL_DEMO" }],
              },
            };
          }
          return { ok: false, code: "not_found", error: "Unknown" };
        },
      },
      projectSettings,
      workspace: stubWorkspace([]),
      host: stubHost(),
      getRoleProfile: () => "full",
      publish: () => undefined,
    });

    const scopes = await bridge.getScopes();
    expect(scopes.configured).toBe(true);
    expect(scopes.scopes).toEqual([
      expect.objectContaining({
        scope: "erp-dev-100",
        profileId: "prof-erp-dev",
        env: "DEV",
        writable: true,
      }),
      expect.objectContaining({
        scope: "erp-prd-100",
        profileId: "prof-erp-prd",
        env: "PRD",
        writable: false,
      }),
    ]);

    const projectScopes = await bridge.getProjectScopes!({ id: "proj-sap", workspaceRoot: dir });
    expect(projectScopes).toEqual(["erp-dev-100"]);

    const list = await bridge.listTransports({
      scope: "erp-dev-100",
      state: "all",
      involvement: "assigned",
      viewer: "GSHULGA",
      sort: "updated",
      limit: 10,
    });
    expect(list.items.map((item) => item.key)).toEqual(["RD0K900001", "RD0K900002"]);

    const detail = await bridge.getTransport({ scope: "erp-dev-100", key: "RD0K900001" });
    expect(detail).toMatchObject({
      key: "RD0K900001",
      title: "Open pricing fix",
      status: "D",
      objects: [{ pgmid: "R3TR", object: "CLAS", objName: "ZCL_DEMO" }],
    });
    expect(calledMethods).toContain("sap.settings");
    expect(calledMethods).toContain("sap.transportOptions");
    expect(calledMethods).toContain("sap.transport");
  });

  it("syncIssueTransportToSapWorkspace binds open D transport, skips released R transport, and is idempotent", async () => {
    const dir = makeTempDir();
    const wtPath = canonicalWorkspacePath(dir);
    const wsId = workspaceIdForPath(wtPath);
    const projectSettings = createSapAdeProjectSettingsStore({
      filePath: NodePath.join(dir, "project-settings.json"),
    });

    const attachCalls: Array<unknown> = [];
    const bindCalls: Array<unknown> = [];
    const boundTransports = new Set<string>();
    let attached = false;
    let roleProfile: SapAdeMcpRoleProfile = "full";

    const bridge = createSapTransportTrackerBridge({
      goHost: {
        rpcManifest: [
          { method: "sap.transports.trackerScopes", access: "read-only" },
          { method: "sap.transports.trackerGet", access: "read-only" },
        ],
        settingsGetAll: async () => ({}),
        rpcCall: async (method, params) => {
          const p = (params ?? {}) as Record<string, unknown>;
          if (method === "sap.transports.trackerScopes") {
            return {
              ok: true,
              data: {
                configured: true,
                scopes: [
                  {
                    scope: "erp-dev-100",
                    profileId: "prof-erp-dev",
                    system: "erp-dev-100",
                    client: "100",
                    label: "ERP DEV",
                    user: "GSHULGA",
                    env: "DEV",
                    writable: true,
                  },
                ],
              },
            };
          }
          if (method === "sap.transports.trackerGet") {
            if (p.key === "RD0K900010") {
              return {
                ok: true,
                data: {
                  viewer: "GSHULGA",
                  writable: true,
                  key: "RD0K900010",
                  title: "Open feature",
                  status: "D",
                  requestType: "K",
                  requestTypeLabel: "Workbench",
                  owner: "GSHULGA",
                  targetSystem: "TEST",
                  updatedAt: "2026-10-01T00:00:00Z",
                  createdAt: "2026-10-01T00:00:00Z",
                  tasks: [],
                  objects: [],
                  importHistory: null,
                },
              };
            }
            if (p.key === "RD0K900099") {
              return {
                ok: true,
                data: {
                  viewer: "GSHULGA",
                  writable: false,
                  key: "RD0K900099",
                  title: "Released history transport",
                  status: "R",
                  requestType: "K",
                  requestTypeLabel: "Workbench",
                  owner: "GSHULGA",
                  targetSystem: "PRD",
                  updatedAt: "2026-10-01T00:00:00Z",
                  createdAt: "2026-10-01T00:00:00Z",
                  tasks: [],
                  objects: [],
                  importHistory: null,
                },
              };
            }
            return { ok: false, code: "not_found", error: "Not found" };
          }
          if (method === "sap.context") {
            return {
              ok: true,
              data: {
                workspace: { id: wsId, kind: "worktree", path: wtPath },
                ...(attached ? { profile: { id: "prof-erp-dev", system: "erp-dev-100" } } : {}),
                transports: [...boundTransports],
              },
            };
          }
          if (method === "sap.attach") {
            attached = true;
            attachCalls.push(p);
            return { ok: true, data: { workspaceId: wsId, profile: { id: p.profileId } } };
          }
          if (method === "sap.bindTransport") {
            boundTransports.add(String(p.number));
            bindCalls.push(p);
            return { ok: true, data: { number: p.number, status: "D" } };
          }
          return { ok: false, code: "not_found", error: "Unknown" };
        },
      },
      projectSettings,
      workspace: stubWorkspace([{ id: wsId, path: wtPath, projectId: "proj-sap" }]),
      host: stubHost(),
      getRoleProfile: () => roleProfile,
      publish: () => undefined,
    });

    // Released R transport must never attach or bind.
    const releasedRes = await bridge.syncIssueTransportToSapWorkspace!({
      threadId: "thread-1",
      projectId: "proj-sap",
      worktreePath: wtPath,
      scope: "erp-dev-100",
      transportNumber: "RD0K900099",
    });
    expect(releasedRes).toEqual({ status: "skipped_released" });
    expect(attachCalls).toHaveLength(0);
    expect(bindCalls).toHaveLength(0);

    // Open D transport attaches profile and binds transport once.
    const openRes = await bridge.syncIssueTransportToSapWorkspace!({
      threadId: "thread-1",
      projectId: "proj-sap",
      worktreePath: wtPath,
      scope: "erp-dev-100",
      transportNumber: "RD0K900010",
    });
    expect(openRes).toEqual({ status: "bound", attachedProfileId: "prof-erp-dev" });
    expect(attachCalls).toHaveLength(1);
    expect(bindCalls).toEqual([{ workspaceId: wsId, number: "RD0K900010" }]);

    // Re-running sync for same transport is a strict idempotent no-op.
    const secondRes = await bridge.syncIssueTransportToSapWorkspace!({
      threadId: "thread-1",
      projectId: "proj-sap",
      worktreePath: wtPath,
      scope: "erp-dev-100",
      transportNumber: "RD0K900010",
    });
    expect(secondRes).toEqual({ status: "already_bound" });
    expect(attachCalls).toHaveLength(1);
    expect(bindCalls).toHaveLength(1);

    // Read-only mode denies createTransport.
    roleProfile = "read-only";
    expect(bridge.isReadOnlyMode!()).toBe(true);
    await expect(
      bridge.createTransport({ scope: "erp-dev-100", title: "Blocked" }),
    ).rejects.toThrow(/ENV_POLICY_DENIED/u);
  });

  it("normalizes legacy QAS env tier and STMS role to TEST", async () => {
    const dir = makeTempDir();
    const projectSettings = createSapAdeProjectSettingsStore({
      filePath: NodePath.join(dir, "project-settings.json"),
    });
    const bridge = createSapTransportTrackerBridge({
      goHost: {
        rpcManifest: [
          { method: "sap.transports.trackerScopes", access: "read-only" },
          { method: "sap.transports.trackerGet", access: "read-only" },
        ],
        settingsGetAll: async () => ({}),
        rpcCall: async (method) => {
          if (method === "sap.transports.trackerScopes") {
            return {
              ok: true,
              data: {
                configured: true,
                scopes: [
                  {
                    scope: "erp-qas-100",
                    profileId: "prof-qas",
                    system: "ERP-QAS",
                    client: "100",
                    label: "ERP QAS",
                    user: "GSHULGA",
                    env: "QAS",
                    writable: true,
                  },
                ],
              },
            };
          }
          if (method === "sap.transports.trackerGet") {
            return {
              ok: true,
              data: {
                viewer: "GSHULGA",
                writable: false,
                key: "RD0K900011",
                title: "Legacy QAS STMS",
                status: "D",
                requestType: "K",
                requestTypeLabel: "Workbench",
                owner: "GSHULGA",
                targetSystem: "TEST",
                updatedAt: "2026-10-01T00:00:00Z",
                createdAt: "2026-10-01T00:00:00Z",
                tasks: [],
                objects: [],
                importHistory: {
                  transport: "RD0K900011",
                  available: true,
                  systems: [
                    {
                      system: "RQ0",
                      role: "QAS",
                      status: "ok",
                      maxRc: 0,
                      lastImportedAt: "2026-10-01T00:00:00Z",
                      steps: [],
                    },
                  ],
                },
              },
            };
          }
          return { ok: false, code: "not_found", error: "Unknown" };
        },
      },
      projectSettings,
      workspace: stubWorkspace([]),
      host: stubHost(),
      getRoleProfile: () => "full",
      publish: () => undefined,
    });

    const scopesResult = await bridge.getScopes();
    expect(scopesResult.scopes[0]?.env).toBe("TEST");
    expect(scopesResult.scopes[0]?.writable).toBe(false);

    const detail = await bridge.getTransport({ scope: "erp-qas-100", key: "RD0K900011" });
    expect(detail?.importHistory?.systems[0]?.role).toBe("TEST");
  });
});
