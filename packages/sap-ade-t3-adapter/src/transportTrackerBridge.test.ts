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
    const abapSkillPath = NodePath.join(
      wtPath,
      ".agents",
      "skills",
      "takt-abap-coding",
      "SKILL.md",
    );
    expect(NodeFS.existsSync(abapSkillPath)).toBe(true);

    // Re-running sync for same transport is an idempotent no-op for SAP binding,
    // while migrating/restoring missing managed skills for already-bound worktrees.
    NodeFS.unlinkSync(abapSkillPath);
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
    expect(NodeFS.existsSync(abapSkillPath)).toBe(true);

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

  it("prefers sap.transports.search and sap.transports.inspect for foreign + own transports, preserving tasks, navigable objects, and STMS route", async () => {
    const dir = makeTempDir();
    const projectSettings = createSapAdeProjectSettingsStore({
      filePath: NodePath.join(dir, "project-settings.json"),
    });
    const calls: Array<{ readonly method: string; readonly params: unknown }> = [];

    const bridge = createSapTransportTrackerBridge({
      goHost: {
        rpcManifest: [
          { method: "sap.transports.trackerScopes", access: "read-only" },
          { method: "sap.transports.search", access: "read-only" },
          { method: "sap.transports.inspect", access: "read-only" },
        ],
        settingsGetAll: async () => ({}),
        rpcCall: async (method, params) => {
          calls.push({ method, params });
          if (method === "sap.transports.trackerScopes") {
            return {
              ok: true,
              data: {
                configured: true,
                scopes: [
                  {
                    scope: "erp-dev",
                    profileId: "prof-dev",
                    system: "E01",
                    client: "100",
                    label: "ERP DEV",
                    user: "DEVUSER",
                    env: "DEV",
                    writable: true,
                  },
                ],
              },
            };
          }
          if (method === "sap.transports.search") {
            return {
              ok: true,
              data: {
                viewer: "DEVUSER",
                env: "DEV",
                items: [
                  {
                    trkorr: "E01K900189",
                    description: "LT-4812 Invoice tax rounding fix",
                    owner: "TEAMDEV",
                    status: "Modifiable",
                    statusCode: "D",
                    type: "workbench",
                    requestType: "K",
                    requestTypeLabel: "Workbench",
                    targetSystem: "TEST",
                    createdAt: "2026-10-10T08:00:00Z",
                    changedAt: "2026-10-12T10:30:00Z",
                    isOwn: false,
                    hasOwnTask: false,
                    taskCount: 1,
                    objectCount: 3,
                  },
                ],
                total: 1,
                nextCursor: null,
                truncated: false,
              },
            };
          }
          if (method === "sap.transports.inspect") {
            return {
              ok: true,
              data: {
                viewer: "DEVUSER",
                env: "DEV",
                writable: false,
                trkorr: "E01K900189",
                description: "LT-4812 Invoice tax rounding fix",
                owner: "TEAMDEV",
                status: "Modifiable",
                statusCode: "D",
                type: "workbench",
                requestType: "K",
                requestTypeLabel: "Workbench",
                targetSystem: "TEST",
                createdAt: "2026-10-10T08:00:00Z",
                changedAt: "2026-10-12T10:30:00Z",
                isOwn: false,
                tasks: [
                  {
                    trkorr: "E01K900190",
                    owner: "TEAMDEV",
                    status: "Modifiable",
                    statusCode: "D",
                    description: "Tax rounding task",
                    isOwn: false,
                    objectCount: 1,
                    objects: [
                      {
                        pgmid: "R3TR",
                        objectType: "CLAS",
                        objectName: "ZCL_ORDER_SERVICE",
                        lockFlag: true,
                        sapUri: "sap://object/CLAS/ZCL_ORDER_SERVICE",
                        taskTrkorr: "E01K900190",
                        description: "Order service",
                        navigable: true,
                      },
                    ],
                  },
                ],
                objects: [
                  {
                    pgmid: "R3TR",
                    objectType: "CLAS",
                    objectName: "ZCL_ORDER_SERVICE",
                    lockFlag: true,
                    sapUri: "sap://object/CLAS/ZCL_ORDER_SERVICE",
                    taskTrkorr: "E01K900190",
                    description: "Order service",
                    navigable: true,
                  },
                ],
                objectCount: 1,
                objectsTruncated: false,
                route: [
                  {
                    env: "DEV",
                    state: "ok",
                    rc: 0,
                    importedAt: "2026-10-11T09:00:00Z",
                    system: "E01",
                    available: true,
                    capabilityBlocked: false,
                  },
                  {
                    env: "TEST",
                    state: "warning",
                    rc: 4,
                    importedAt: "2026-10-12T10:15:00Z",
                    system: "T01",
                    available: true,
                    capabilityBlocked: false,
                  },
                  {
                    env: "PRD",
                    state: "pending",
                    rc: null,
                    importedAt: null,
                    system: "P01",
                    available: false,
                    capabilityBlocked: true,
                    note: "STMS отключён в PROD",
                  },
                ],
              },
            };
          }
          return { ok: false, code: "not_found", error: `Unknown RPC: ${method}` };
        },
      },
      projectSettings,
      workspace: stubWorkspace([]),
      host: stubHost(),
      getRoleProfile: () => "full",
      publish: () => undefined,
    });

    const list = await bridge.listTransports({
      scope: "erp-dev",
      state: "open",
      involvement: "all",
      query: "TEAMDEV",
      sort: "updated",
      limit: 20,
    });
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      key: "E01K900189",
      owner: "TEAMDEV",
      isOwn: false,
      hasOwnTask: false,
      status: "D",
    });

    const detail = await bridge.getTransport({ scope: "erp-dev", key: "E01K900189" });
    expect(detail).toMatchObject({
      key: "E01K900189",
      owner: "TEAMDEV",
      isOwn: false,
      objectsTruncated: false,
      tasks: [
        expect.objectContaining({
          number: "E01K900190",
          owner: "TEAMDEV",
          isOwn: false,
          objectCount: 1,
        }),
      ],
      objects: [
        expect.objectContaining({
          object: "CLAS",
          objName: "ZCL_ORDER_SERVICE",
          lockFlag: true,
          taskTrkorr: "E01K900190",
          navigable: true,
          sapUri: "sap://object/CLAS/ZCL_ORDER_SERVICE",
        }),
      ],
    });
    expect(detail?.route?.map((stage) => stage.env)).toEqual(["DEV", "TEST", "PRD"]);
    expect(calls.map((c) => c.method)).toContain("sap.transports.search");
    expect(calls.map((c) => c.method)).toContain("sap.transports.inspect");
  });

  it("deduplicates typeless and duplicate E071 objects in parseDetail and forwards owner + query filtering", async () => {
    const dir = makeTempDir();
    const projectSettings = createSapAdeProjectSettingsStore({
      filePath: NodePath.join(dir, "project-settings.json"),
    });
    const searchCalls: Array<Record<string, unknown>> = [];

    const bridge = createSapTransportTrackerBridge({
      goHost: {
        rpcManifest: [
          { method: "sap.transports.trackerScopes", access: "read-only" },
          { method: "sap.transports.search", access: "read-only" },
          { method: "sap.transports.inspect", access: "read-only" },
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
                    scope: "erp-dev",
                    profileId: "prof-dev",
                    system: "D01",
                    client: "100",
                    label: "ERP DEV",
                    user: "DEVUSER",
                    env: "DEV",
                    writable: true,
                  },
                ],
              },
            };
          }
          if (method === "sap.transports.search") {
            searchCalls.push(p);
            return {
              ok: true,
              data: {
                viewer: "DEVUSER",
                items: [
                  {
                    key: "D01K900100",
                    title: "Demo order calculation",
                    statusCode: "D",
                    requestType: "K",
                    owner: "OTHERUSER",
                    targetSystem: "TEST",
                    updatedAt: "2026-10-12T10:00:00Z",
                    createdAt: "2026-10-10T08:00:00Z",
                  },
                ],
                nextCursor: null,
              },
            };
          }
          if (method === "sap.transports.inspect") {
            return {
              ok: true,
              data: {
                viewer: "DEVUSER",
                writable: true,
                trkorr: "D01K900100",
                description: "Demo order calculation",
                statusCode: "D",
                requestType: "K",
                owner: "DEVUSER",
                targetSystem: "TEST",
                updatedAt: "2026-10-12T10:00:00Z",
                createdAt: "2026-10-10T08:00:00Z",
                tasks: [],
                objects: [
                  {
                    pgmid: "R3TR",
                    object: "-",
                    objName: "ZCL_DEMO_ORDER",
                    description: "Order service",
                    navigable: false,
                  },
                  {
                    pgmid: "R3TR",
                    object: "",
                    objName: "ZCL_DEMO_REPO",
                    navigable: false,
                  },
                  {
                    pgmid: "R3TR",
                    objectType: "CLAS",
                    objectName: "ZCL_DEMO_ORDER",
                    taskTrkorr: "D01K900101",
                    sapUri: "sap://object/CLAS/ZCL_DEMO_ORDER",
                    navigable: true,
                    lockFlag: true,
                  },
                  {
                    pgmid: "R3TR",
                    objectType: "CLAS",
                    objectName: "ZCL_DEMO_ORDER",
                    navigable: false,
                  },
                  {
                    pgmid: "R3TR",
                    objectType: "CLAS",
                    objectName: "ZCL_DEMO_REPO",
                    taskTrkorr: "D01K900101",
                    sapUri: "sap://object/CLAS/ZCL_DEMO_REPO",
                    navigable: true,
                  },
                ],
              },
            };
          }
          return { ok: false, code: "not_found", error: `Unknown RPC: ${method}` };
        },
      },
      projectSettings,
      workspace: stubWorkspace([]),
      host: stubHost(),
      getRoleProfile: () => "full",
      publish: () => undefined,
    });

    await bridge.listTransports({
      scope: "erp-dev",
      state: "open",
      involvement: "all",
      owner: "OTHERUSER",
      query: "demo",
      sort: "updated",
      limit: 20,
    });
    expect(searchCalls[0]).toMatchObject({
      scope: "erp-dev",
      owner: "OTHERUSER",
      query: "demo",
    });

    const detail = await bridge.getTransport({ scope: "erp-dev", key: "D01K900100" });
    expect(detail?.objects).toEqual([
      {
        pgmid: "R3TR",
        object: "CLAS",
        objName: "ZCL_DEMO_ORDER",
        description: "Order service",
        lockFlag: true,
        sapUri: "sap://object/CLAS/ZCL_DEMO_ORDER",
        taskTrkorr: "D01K900101",
        navigable: true,
      },
      {
        pgmid: "R3TR",
        object: "CLAS",
        objName: "ZCL_DEMO_REPO",
        sapUri: "sap://object/CLAS/ZCL_DEMO_REPO",
        taskTrkorr: "D01K900101",
        navigable: true,
      },
    ]);
  });

  it("filters by owner and matches item.owner in query on sap.transportOptions fallback", async () => {
    const dir = makeTempDir();
    const projectSettings = createSapAdeProjectSettingsStore({
      filePath: NodePath.join(dir, "project-settings.json"),
    });
    const bridge = createSapTransportTrackerBridge({
      goHost: {
        rpcManifest: [
          { method: "sap.settings", access: "read-only" },
          { method: "sap.transportOptions", access: "read-only" },
        ],
        settingsGetAll: async () => ({}),
        rpcCall: async (method) => {
          if (method === "sap.settings") {
            return {
              ok: true,
              data: {
                profiles: [
                  {
                    id: "prof-dev",
                    system: "erp-dev",
                    client: "100",
                    label: "ERP DEV",
                    user: "DEVUSER",
                  },
                ],
              },
            };
          }
          if (method === "sap.transportOptions") {
            return {
              ok: true,
              data: {
                transports: [
                  {
                    number: "D01K900100",
                    text: "Order service update",
                    status: "D",
                    owner: "DEVUSER",
                    updatedAt: "2026-10-12T10:00:00Z",
                  },
                  {
                    number: "D01K900200",
                    text: "Delivery print layout",
                    status: "D",
                    owner: "OTHERUSER",
                    updatedAt: "2026-10-11T10:00:00Z",
                  },
                ],
              },
            };
          }
          return { ok: false, code: "not_found", error: `Unknown RPC: ${method}` };
        },
      },
      projectSettings,
      workspace: stubWorkspace([]),
      host: stubHost(),
      getRoleProfile: () => "full",
      publish: () => undefined,
    });

    const byOwnerQuery = await bridge.listTransports({
      scope: "erp-dev",
      state: "open",
      involvement: "all",
      query: "otheruser",
      sort: "updated",
      limit: 20,
    });
    expect(byOwnerQuery.items.map((item) => item.key)).toEqual(["D01K900200"]);

    const byExplicitOwner = await bridge.listTransports({
      scope: "erp-dev",
      state: "open",
      involvement: "all",
      owner: "OTHERUSER",
      sort: "updated",
      limit: 20,
    });
    expect(byExplicitOwner.items.map((item) => item.key)).toEqual(["D01K900200"]);
  });
});
