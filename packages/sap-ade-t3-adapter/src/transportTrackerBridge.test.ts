// oxlint-disable effecttsgo/node-builtin-import -- Uses temporary directory for project settings fixture.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { SapAdeMcpRoleProfile } from "@sap-ade/core/ports";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { SapAdeHostServicesShape } from "./hostServices.ts";
import {
  canonicalWorkspacePath,
  workspaceIdForPath,
  type SapAdeWorkspacePort,
} from "./ports/workspaceT3.ts";
import { createSapAdeProjectSettingsStore } from "./projectSettings.ts";
import { createSapTransportTrackerBridge } from "./transportTrackerBridge.ts";

const LEGACY_TIER = ["Q", "A", "S"].join("");
const tempDirs: string[] = [];

const makeDir = (): string => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sap-transport-bridge-"));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

const makeBridge = (options: {
  readonly dir: string;
  readonly rpcManifest: ReadonlyArray<{
    readonly method: string;
    readonly access: "read-only" | "operate";
  }>;
  readonly rpcCall: Parameters<typeof createSapTransportTrackerBridge>[0]["goHost"]["rpcCall"];
  readonly worktrees?: ReadonlyArray<{ id: string; path: string; projectId: string }>;
  readonly getRoleProfile?: () => SapAdeMcpRoleProfile;
}) => {
  const projectSettings = createSapAdeProjectSettingsStore({
    filePath: NodePath.join(options.dir, "project-settings.json"),
  });
  const workspace = {
    listWorkspaces: async () => ({
      workspaces: (options.worktrees ?? []).map((wt) => ({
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
  } as unknown as SapAdeWorkspacePort;
  const host = {
    listActiveThreads: () => Effect.succeed([]),
    listProjects: () => Effect.succeed([]),
  } as unknown as SapAdeHostServicesShape;

  const bridge = createSapTransportTrackerBridge({
    goHost: {
      rpcManifest: options.rpcManifest,
      settingsGetAll: async () => ({}),
      rpcCall: options.rpcCall,
    },
    projectSettings,
    workspace,
    host,
    getRoleProfile: options.getRoleProfile ?? (() => "full"),
    publish: () => undefined,
  });
  return { bridge, projectSettings };
};

describe("createSapTransportTrackerBridge", () => {
  it("falls back to sap.settings, sap.transportOptions, and sap.transport with owner/query filtering", async () => {
    const dir = makeDir();
    const called: string[] = [];
    const { bridge, projectSettings } = makeBridge({
      dir,
      rpcManifest: [
        { method: "sap.settings", access: "read-only" },
        { method: "sap.transportOptions", access: "read-only" },
        { method: "sap.transport", access: "read-only" },
      ],
      rpcCall: async (method, params) => {
        called.push(method);
        if (method === "sap.settings") {
          return {
            ok: true,
            data: {
              profiles: [
                {
                  id: "prof-dev",
                  system: "dev-100",
                  client: "100",
                  label: "ERP DEV",
                  user: "DEVUSER",
                },
                {
                  id: "prof-prd",
                  system: "prd-100",
                  client: "100",
                  label: "ERP PRD",
                  user: "DEVUSER",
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
                        number: "DEVK900002",
                        text: "Released fix",
                        status: "R",
                        owner: "DEVUSER",
                        updatedAt: "2026-10-02T00:00:00Z",
                      },
                    ]
                  : [
                      {
                        number: "DEVK900001",
                        text: "Open pricing fix",
                        status: "D",
                        owner: "DEVUSER",
                        updatedAt: "2026-10-03T00:00:00Z",
                      },
                      {
                        number: "DEVK900200",
                        text: "Delivery layout",
                        status: "D",
                        owner: "OTHERUSER",
                        updatedAt: "2026-10-01T00:00:00Z",
                      },
                    ],
            },
          };
        }
        if (method === "sap.transport") {
          return {
            ok: true,
            data: {
              number: "DEVK900001",
              text: "Open pricing fix",
              status: "D",
              owner: "DEVUSER",
              objects: [{ pgmid: "R3TR", object: "CLAS", objName: "ZCL_DEMO" }],
            },
          };
        }
        return { ok: false, code: "not_found", error: "Unknown" };
      },
    });
    projectSettings.set({
      projectId: "proj-sap",
      workspaceRoot: dir,
      isSapRepository: true,
      defaultProfileId: "prof-dev",
      autoAttachWorktrees: true,
    });

    const scopes = await bridge.getScopes();
    expect(scopes.configured).toBe(true);
    expect(scopes.scopes).toEqual([
      expect.objectContaining({ scope: "dev-100", env: "DEV", writable: true }),
      expect.objectContaining({ scope: "prd-100", env: "PRD", writable: false }),
    ]);
    expect(await bridge.getProjectScopes!({ id: "proj-sap", workspaceRoot: dir })).toEqual([
      "dev-100",
    ]);

    const list = await bridge.listTransports({
      scope: "dev-100",
      state: "all",
      involvement: "assigned",
      viewer: "DEVUSER",
      sort: "updated",
      limit: 10,
    });
    expect(list.items.map((i) => i.key)).toEqual(["DEVK900001", "DEVK900002"]);

    expect(
      (
        await bridge.listTransports({
          scope: "dev-100",
          state: "open",
          involvement: "all",
          query: "otheruser",
          sort: "updated",
          limit: 20,
        })
      ).items.map((i) => i.key),
    ).toEqual(["DEVK900200"]);
    expect(
      (
        await bridge.listTransports({
          scope: "dev-100",
          state: "open",
          involvement: "all",
          owner: "OTHERUSER",
          sort: "updated",
          limit: 20,
        })
      ).items.map((i) => i.key),
    ).toEqual(["DEVK900200"]);

    expect(await bridge.getTransport({ scope: "dev-100", key: "DEVK900001" })).toMatchObject({
      key: "DEVK900001",
      status: "D",
      objects: [{ object: "CLAS", objName: "ZCL_DEMO" }],
    });
    expect(called).toEqual(
      expect.arrayContaining(["sap.settings", "sap.transportOptions", "sap.transport"]),
    );
  });

  it("syncs open D transport idempotently, skips released R transport, heals skills, and blocks read-only create", async () => {
    const dir = makeDir();
    const wtPath = canonicalWorkspacePath(dir);
    const wsId = workspaceIdForPath(wtPath);
    const attachCalls: unknown[] = [];
    const bindCalls: unknown[] = [];
    const bound = new Set<string>();
    let attached = false;
    let roleProfile: SapAdeMcpRoleProfile = "full";

    const { bridge } = makeBridge({
      dir,
      worktrees: [{ id: wsId, path: wtPath, projectId: "proj-sap" }],
      getRoleProfile: () => roleProfile,
      rpcManifest: [
        { method: "sap.transports.trackerScopes", access: "read-only" },
        { method: "sap.transports.trackerGet", access: "read-only" },
      ],
      rpcCall: async (method, params) => {
        const p = (params ?? {}) as Record<string, unknown>;
        if (method === "sap.transports.trackerScopes") {
          return {
            ok: true,
            data: {
              configured: true,
              scopes: [
                {
                  scope: "dev-100",
                  profileId: "prof-dev",
                  system: "dev-100",
                  client: "100",
                  label: "DEV",
                  user: "DEVUSER",
                  env: "DEV",
                  writable: true,
                },
              ],
            },
          };
        }
        if (method === "sap.transports.trackerGet") {
          if (p.key === "DEVK900010")
            return {
              ok: true,
              data: {
                viewer: "DEVUSER",
                writable: true,
                key: "DEVK900010",
                title: "Open",
                status: "D",
                requestType: "K",
                owner: "DEVUSER",
                tasks: [],
                objects: [],
                importHistory: null,
              },
            };
          if (p.key === "DEVK900099")
            return {
              ok: true,
              data: {
                viewer: "DEVUSER",
                writable: false,
                key: "DEVK900099",
                title: "Released",
                status: "R",
                requestType: "K",
                owner: "DEVUSER",
                tasks: [],
                objects: [],
                importHistory: null,
              },
            };
        }
        if (method === "sap.context")
          return {
            ok: true,
            data: {
              workspace: { id: wsId, kind: "worktree", path: wtPath },
              ...(attached ? { profile: { id: "prof-dev", system: "dev-100" } } : {}),
              transports: [...bound],
            },
          };
        if (method === "sap.attach") {
          attached = true;
          attachCalls.push(p);
          return { ok: true, data: { workspaceId: wsId, profile: { id: p.profileId } } };
        }
        if (method === "sap.bindTransport") {
          bound.add(String(p.number));
          bindCalls.push(p);
          return { ok: true, data: { number: p.number, status: "D" } };
        }
        return { ok: false, code: "not_found", error: "Not found" };
      },
    });

    expect(
      await bridge.syncIssueTransportToSapWorkspace!({
        threadId: "t1",
        projectId: "proj-sap",
        worktreePath: wtPath,
        scope: "dev-100",
        transportNumber: "DEVK900099",
      }),
    ).toEqual({ status: "skipped_released" });
    expect(attachCalls).toHaveLength(0);

    expect(
      await bridge.syncIssueTransportToSapWorkspace!({
        threadId: "t1",
        projectId: "proj-sap",
        worktreePath: wtPath,
        scope: "dev-100",
        transportNumber: "DEVK900010",
      }),
    ).toEqual({ status: "bound", attachedProfileId: "prof-dev" });
    const skillPath = NodePath.join(wtPath, ".agents", "skills", "takt-abap-coding", "SKILL.md");
    expect(NodeFS.existsSync(skillPath)).toBe(true);

    NodeFS.unlinkSync(skillPath);
    expect(
      await bridge.syncIssueTransportToSapWorkspace!({
        threadId: "t1",
        projectId: "proj-sap",
        worktreePath: wtPath,
        scope: "dev-100",
        transportNumber: "DEVK900010",
      }),
    ).toEqual({ status: "already_bound" });
    expect(attachCalls).toHaveLength(1);
    expect(bindCalls).toHaveLength(1);
    expect(NodeFS.existsSync(skillPath)).toBe(true);

    roleProfile = "read-only";
    expect(bridge.isReadOnlyMode!()).toBe(true);
    await expect(bridge.createTransport({ scope: "dev-100", title: "Blocked" })).rejects.toThrow(
      /ENV_POLICY_DENIED/u,
    );
  });

  it("normalizes legacy tier & STMS role to TEST, prefers search/inspect, and deduplicates E071 objects", async () => {
    const dir = makeDir();
    const searchCalls: Array<Record<string, unknown>> = [];
    const { bridge } = makeBridge({
      dir,
      rpcManifest: [
        { method: "sap.transports.trackerScopes", access: "read-only" },
        { method: "sap.transports.search", access: "read-only" },
        { method: "sap.transports.inspect", access: "read-only" },
      ],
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
                  system: "E01",
                  client: "100",
                  label: "DEV",
                  user: "DEVUSER",
                  env: "DEV",
                  writable: true,
                },
                {
                  scope: "erp-test",
                  profileId: "prof-test",
                  system: "T01",
                  client: "200",
                  label: "TEST",
                  user: "DEVUSER",
                  env: LEGACY_TIER,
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
                  trkorr: "E01K900189",
                  description: "Tax fix",
                  owner: "TEAMDEV",
                  statusCode: "D",
                  requestType: "K",
                  isOwn: false,
                  hasOwnTask: false,
                  taskCount: 1,
                  objectCount: 2,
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
              writable: false,
              trkorr: "E01K900189",
              description: "Tax fix",
              owner: "TEAMDEV",
              statusCode: "D",
              requestType: "K",
              isOwn: false,
              tasks: [
                {
                  trkorr: "E01K900190",
                  owner: "TEAMDEV",
                  statusCode: "D",
                  description: "Task",
                  isOwn: false,
                  objectCount: 1,
                  objects: [],
                },
              ],
              objects: [
                {
                  pgmid: "R3TR",
                  object: "-",
                  objName: "ZCL_ORDER_SERVICE",
                  description: "Order service",
                  navigable: false,
                },
                { pgmid: "R3TR", object: "", objName: "ZCL_DEMO_REPO", navigable: false },
                {
                  pgmid: "R3TR",
                  objectType: "CLAS",
                  objectName: "ZCL_ORDER_SERVICE",
                  taskTrkorr: "E01K900190",
                  sapUri: "sap://object/CLAS/ZCL_ORDER_SERVICE",
                  navigable: true,
                  lockFlag: true,
                },
                {
                  pgmid: "R3TR",
                  objectType: "CLAS",
                  objectName: "ZCL_ORDER_SERVICE",
                  navigable: false,
                },
                {
                  pgmid: "R3TR",
                  objectType: "CLAS",
                  objectName: "ZCL_DEMO_REPO",
                  taskTrkorr: "E01K900190",
                  sapUri: "sap://object/CLAS/ZCL_DEMO_REPO",
                  navigable: true,
                },
              ],
              route: [
                {
                  env: "DEV",
                  state: "ok",
                  rc: 0,
                  system: "E01",
                  available: true,
                  capabilityBlocked: false,
                },
                {
                  env: "TEST",
                  state: "warning",
                  rc: 4,
                  system: "T01",
                  available: true,
                  capabilityBlocked: false,
                },
                {
                  env: "PRD",
                  state: "pending",
                  rc: null,
                  system: "P01",
                  available: false,
                  capabilityBlocked: true,
                },
              ],
              importHistory: {
                transport: "E01K900189",
                available: true,
                systems: [
                  {
                    system: "T01",
                    role: LEGACY_TIER,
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
    });

    const scopes = await bridge.getScopes();
    expect(scopes.scopes[1]).toMatchObject({ env: "TEST", writable: false });

    const list = await bridge.listTransports({
      scope: "erp-dev",
      state: "open",
      involvement: "all",
      owner: "TEAMDEV",
      query: "tax",
      sort: "updated",
      limit: 20,
    });
    expect(searchCalls[0]).toMatchObject({ scope: "erp-dev", owner: "TEAMDEV", query: "tax" });
    expect(list.items[0]).toMatchObject({
      key: "E01K900189",
      owner: "TEAMDEV",
      isOwn: false,
      status: "D",
    });

    const detail = await bridge.getTransport({ scope: "erp-dev", key: "E01K900189" });
    expect(detail?.route?.map((r) => r.env)).toEqual(["DEV", "TEST", "PRD"]);
    expect(detail?.importHistory?.systems[0]?.role).toBe("TEST");
    expect(detail?.tasks[0]).toMatchObject({ number: "E01K900190", owner: "TEAMDEV" });
    expect(detail?.objects).toEqual([
      {
        pgmid: "R3TR",
        object: "CLAS",
        objName: "ZCL_ORDER_SERVICE",
        description: "Order service",
        lockFlag: true,
        sapUri: "sap://object/CLAS/ZCL_ORDER_SERVICE",
        taskTrkorr: "E01K900190",
        navigable: true,
      },
      {
        pgmid: "R3TR",
        object: "CLAS",
        objName: "ZCL_DEMO_REPO",
        sapUri: "sap://object/CLAS/ZCL_DEMO_REPO",
        taskTrkorr: "E01K900190",
        navigable: true,
      },
    ]);
  });
});
