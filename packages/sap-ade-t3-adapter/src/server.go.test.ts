// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect -- Go host engine integration tests.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { AuthOrchestrationOperateScope, type ProjectId, type ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import { HttpRouter, HttpServer } from "effect/http";
import type * as NetAddress from "effect/net/NetAddress";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "@effect/vitest";

import {
  SapAdeHostServices,
  type SapAdeThreadRecord,
  type SapAdeWorkspaceDomainEvent,
} from "./hostServices.ts";
import {
  getActiveSapAdeMcpBridge,
  isSapAdeMcpEnabled,
  registerActiveSapAdeMcpBridge,
  setSapAdeMcpEnabled,
} from "./mcpSeam.ts";
import { canonicalWorkspacePath, workspaceIdForPath } from "./ports/workspaceT3.ts";
import {
  isMaterializableSapContextWorkspace,
  isMaterializableWorkspace,
  makeSapAdeHttpLayer,
  resolveSapAdeEngineMode,
} from "./server.ts";
import { resolveSapAdeSidecar } from "./sidecarPath.ts";
import {
  buildSapTestHandler,
  createGitTemplate,
  makeTestHost,
  mcpReq,
  openTestWs,
  rpcReq,
  runGit,
  sapFlagsLayer,
  writeMockGoDaemon,
} from "./testing/serverTestHarness.ts";
import { skipWhenSidecarUnavailable } from "./testing/sidecarRequirement.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const DYNAMIC_TOOLS = [
  {
    name: "sap_dynamic_read",
    description: "Dynamic read-only Go tool",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "sap_dynamic_write",
    description: "Dynamic mutating Go tool",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
] as const;

let gitTemplateDir = "";
const tempDirs: string[] = [];
const disposers: Array<() => Promise<void>> = [];

beforeAll(() => {
  gitTemplateDir = createGitTemplate("sap-ade-server-go-git-");
});

afterAll(() => {
  if (gitTemplateDir) NodeFS.rmSync(gitTemplateDir, { recursive: true, force: true });
});

const makeRoot = (): string => {
  const dir = makeTestTempDir("sap-ade-server-go-");
  tempDirs.push(dir);
  return dir;
};

const initGitRepo = (dir: string): void => {
  NodeFS.cpSync(gitTemplateDir, dir, { recursive: true, force: true });
};

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
  registerActiveSapAdeMcpBridge(undefined);
  setSapAdeMcpEnabled(true);
  for (const dir of tempDirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

describe("SAP ADE HTTP layer (Go host engine)", () => {
  it("runs on Go engine without legacy sqlite/settings, enforces rpcManifest, and warns on SAP_ADE_ENGINE=js", async () => {
    expect(resolveSapAdeEngineMode()).toBe("go");
    expect(resolveSapAdeEngineMode({ SAP_ADE_ENGINE: " GO " })).toBe("go");
    expect(resolveSapAdeEngineMode({ SAP_ADE_ENGINE: "js" })).toBe("go");

    const warnings: string[] = [];
    const root = makeRoot();
    const goHost = writeMockGoDaemon(root, { initTools: DYNAMIC_TOOLS });
    const roBuilt = buildSapTestHandler({
      host: makeTestHost({ projectRoot: root, canOperate: false }),
      options: { goHost },
      env: { SAP_ADE_ENGINE: "js" },
      logger: Logger.make(({ logLevel, message }) => {
        if (logLevel === "Warn") warnings.push(String(message));
      }),
      disposers,
    });
    await roBuilt.ready();

    expect(warnings.some((m) => m.includes("SAP_ADE_ENGINE=js") && m.includes("v0.8.0"))).toBe(
      true,
    );
    expect(
      await (await roBuilt.handler(new Request("http://localhost/api/sap-ade/health"))).json(),
    ).toMatchObject({ ok: true, enabled: true, goSidecar: { available: true } });
    expect(NodeFS.existsSync(NodePath.join(root, "sap-ade", "state.sqlite"))).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(root, "sap-ade", "settings.json"))).toBe(false);

    expect(
      await (await roBuilt.handler(rpcReq("sap.custom.read", { params: { ping: 1 } }))).json(),
    ).toEqual({ ok: true, data: { custom: true, echo: { ping: 1 } } });
    expect((await roBuilt.handler(rpcReq("sap.attach", {}))).status).toBe(403);
    expect(await (await roBuilt.handler(rpcReq("sap.attach", {}))).json()).toMatchObject({
      code: "insufficient_scope",
      requiredScope: AuthOrchestrationOperateScope,
    });
    expect((await roBuilt.handler(rpcReq("sap.compare", {}))).status).toBe(404);
  });

  it("runs host post-hooks, rejects legacy sap.taskClose.*, forwards workspace events, and enforces dynamic MCP + settings toggles", async () => {
    const projectRoot = makeRoot();
    const worktreeDir = NodePath.join(projectRoot, "wt-jira");
    NodeFS.mkdirSync(worktreeDir, { recursive: true });
    const profileDir = NodePath.join(projectRoot, "providers", "antigravity", "profile-hash");
    NodeFS.mkdirSync(NodePath.join(profileDir, "config"), { recursive: true, mode: 0o700 });
    const wsId = workspaceIdForPath(canonicalWorkspacePath(worktreeDir));

    const linkedTransports: Array<{ transportNumber: string; transportText: string }> = [];
    const subscribed = Promise.withResolvers<(event: SapAdeWorkspaceDomainEvent) => void>();
    const thread: SapAdeThreadRecord = {
      id: "thread-1" as ThreadId,
      projectId: "project-1" as ProjectId,
      title: "Fix billing",
      branch: "feat/lt-42",
      worktreePath: worktreeDir,
      archivedAt: null,
      deletedAt: null,
      issues: [{ tracker: "jira", displayKey: "LT-42", title: "Billing fix" }],
    };

    const built = buildSapTestHandler({
      host: makeTestHost({
        projectRoot,
        threads: [thread],
        overrides: {
          subscribeWorkspaceEvents: (listener) => Effect.sync(() => subscribed.resolve(listener)),
          linkTransportJiraIssue: (input) =>
            Effect.sync(() => {
              linkedTransports.push({
                transportNumber: input.transportNumber,
                transportText: input.transportText,
              });
              return null;
            }),
        },
      }),
      options: { goHost: writeMockGoDaemon(projectRoot, { initTools: DYNAMIC_TOOLS }) },
      disposers,
    });
    await built.ready();
    const emitWsEvent = await subscribed.promise;
    const caller = {
      surface: "panel",
      contributionId: "sap",
      workspaceId: wsId,
      threadId: "thread-1",
    };

    expect(
      (
        await built.handler(
          rpcReq("sap.attach", {
            params: { workspaceId: wsId, profileId: "prof-dev-100" },
            caller,
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      await (
        await built.handler(
          rpcReq("sap.context", {
            params: { workspaceId: wsId, worktreePath: worktreeDir },
            caller,
          }),
        )
      ).json(),
    ).toMatchObject({ ok: true, data: { issues: [{ displayKey: "LT-42" }] } });
    expect(
      NodeFS.existsSync(
        NodePath.join(worktreeDir, ".agents", "skills", "takt-worktree", "SKILL.md"),
      ),
    ).toBe(true);

    await built.handler(
      rpcReq("sap.bindTransport", {
        params: { workspaceId: wsId, number: "DEVK900777", text: "LT-42 Billing transport" },
        caller,
      }),
    );
    expect(linkedTransports).toEqual([
      { transportNumber: "DEVK900777", transportText: "LT-42 Billing transport" },
    ]);

    expect(
      await (
        await built.handler(
          rpcReq("sap.publications.history", { params: { workspaceId: wsId }, caller }),
        )
      ).json(),
    ).toMatchObject({ ok: true, data: { summary: { publishedCount: 1 } } });

    for (const removed of [
      "sap.taskClose.prepare",
      "sap.taskClose.get",
      "sap.taskClose.postToJira",
    ]) {
      expect((await built.handler(rpcReq(removed, { params: { workspaceId: wsId } }))).status).toBe(
        404,
      );
    }

    // Dynamic MCP profile + Antigravity plugin + sap.settings.changed toggles
    const pluginConfigPath = NodePath.join(
      profileDir,
      "config",
      "plugins",
      "sap-ade",
      "mcp_config.json",
    );
    const token = getActiveSapAdeMcpBridge()!.token;
    expect(NodeFS.existsSync(pluginConfigPath)).toBe(true);
    expect(
      await (
        await built.handler(
          mcpReq(
            token,
            projectRoot,
            { jsonrpc: "2.0", id: 1, method: "tools/list" },
            { "x-sap-ade-mcp-profile": "read-only" },
          ),
        )
      ).json(),
    ).toMatchObject({ result: { tools: [{ name: "sap_dynamic_read" }] } });
    expect(
      await (
        await built.handler(
          mcpReq(
            token,
            projectRoot,
            {
              jsonrpc: "2.0",
              id: 2,
              method: "tools/call",
              params: { name: "sap_dynamic_write", arguments: {} },
            },
            { "x-sap-ade-mcp-profile": "read-only" },
          ),
        )
      ).json(),
    ).toMatchObject({ error: { code: -32602 } });

    await built.handler(
      rpcReq("sap.test.emitSettingsChanged", {
        params: { key: "mcpRoleProfile", agentMcp: false, mcpRoleProfile: "read-only" },
      }),
    );
    expect(isSapAdeMcpEnabled()).toBe(false);
    expect(getActiveSapAdeMcpBridge()?.roleProfile).toBe("read-only");
    expect(NodeFS.existsSync(pluginConfigPath)).toBe(false);

    await built.handler(
      rpcReq("sap.test.emitSettingsChanged", {
        params: { key: "agentMcp", agentMcp: true, mcpRoleProfile: "full" },
      }),
    );
    expect(isSapAdeMcpEnabled()).toBe(true);
    expect(getActiveSapAdeMcpBridge()?.roleProfile).toBeUndefined();
    expect(NodeFS.existsSync(pluginConfigPath)).toBe(true);

    // Workspace event forwarding
    const wtPath = NodePath.join(projectRoot, "wt-events");
    const expectedWsId = workspaceIdForPath(canonicalWorkspacePath(wtPath));
    emitWsEvent({ type: "workspace.changed", path: wtPath, threadId: "thread-evt" });
    emitWsEvent({ type: "workspace.removed", path: wtPath, threadId: "thread-evt" });
    expect(await (await built.handler(rpcReq("sap.test.getState", {}))).json()).toMatchObject({
      data: {
        receivedWorkspaceEvents: [
          { method: "workspace.changed", params: { workspaceId: expectedWsId } },
          {
            method: "workspace.removed",
            params: { workspaceId: expectedWsId, workspaceListId: "thread-evt" },
          },
        ],
      },
    });
  });

  it("normalizes web workspaceRoot payloads to canonical wt:<hash> and fails closed on mismatched threadId", async () => {
    const projectRoot = makeRoot();
    const worktreeDir = NodePath.join(projectRoot, "wt-sales");
    NodeFS.mkdirSync(worktreeDir, { recursive: true });
    const projectWsId = workspaceIdForPath(canonicalWorkspacePath(projectRoot));
    const wtWsId = workspaceIdForPath(canonicalWorkspacePath(worktreeDir));

    const built = buildSapTestHandler({
      host: makeTestHost({
        projectRoot,
        threads: [
          {
            id: "thread-wt" as ThreadId,
            projectId: "project-1" as ProjectId,
            title: "Sales",
            branch: "feat/sap",
            worktreePath: worktreeDir,
            archivedAt: null,
            deletedAt: null,
            issues: [{ tracker: "jira", displayKey: "LT-100", title: "Sales" }],
          },
          {
            id: "thread-repo" as ThreadId,
            projectId: "project-1" as ProjectId,
            title: "Repo",
            branch: "main",
            worktreePath: null,
            archivedAt: null,
            deletedAt: null,
          },
        ],
      }),
      disposers,
    });
    await built.ready();

    const wtCaller = {
      surface: "panel",
      contributionId: "sap",
      workspaceId: worktreeDir,
      threadId: "thread-wt",
    };
    expect(
      await (
        await built.handler(
          rpcReq("sap.context", {
            params: { workspaceRoot: worktreeDir, threadId: "thread-wt" },
            caller: wtCaller,
          }),
        )
      ).json(),
    ).toMatchObject({ ok: true, data: { workspaceId: wtWsId } });
    expect(
      NodeFS.existsSync(
        NodePath.join(worktreeDir, ".agents", "skills", "takt-abap-coding", "SKILL.md"),
      ),
    ).toBe(false);

    expect(
      await (
        await built.handler(
          rpcReq("sap.attachmentOptions", {
            params: { workspaceId: worktreeDir },
            caller: wtCaller,
          }),
        )
      ).json(),
    ).toMatchObject({ ok: true, data: [{ id: "prof-dev-100" }] });

    expect(
      await (
        await built.handler(
          rpcReq("sap.attach", {
            params: { workspaceId: wtWsId, profileId: "prof-dev-100" },
            caller: wtCaller,
          }),
        )
      ).json(),
    ).toMatchObject({ ok: true, data: { workspaceId: wtWsId, profile: { id: "prof-dev-100" } } });

    const abapSkill = NodePath.join(
      worktreeDir,
      ".agents",
      "skills",
      "takt-abap-coding",
      "SKILL.md",
    );
    expect(NodeFS.existsSync(abapSkill)).toBe(true);
    NodeFS.unlinkSync(abapSkill);
    expect(
      await (
        await built.handler(
          rpcReq("sap.context", {
            params: { workspaceRoot: worktreeDir, threadId: "thread-wt" },
            caller: wtCaller,
          }),
        )
      ).json(),
    ).toMatchObject({
      ok: true,
      data: { workspaceId: wtWsId, issues: [{ displayKey: "LT-100" }] },
    });
    expect(NodeFS.existsSync(abapSkill)).toBe(true);

    // Repo thread & params-only resolution
    expect(
      await (
        await built.handler(
          rpcReq("sap.context", {
            params: { workspaceRoot: projectRoot, threadId: "thread-repo" },
          }),
        )
      ).json(),
    ).toMatchObject({ ok: true, data: { workspaceId: projectWsId } });

    // Mismatched threadId fails closed
    expect(
      await (
        await built.handler(
          rpcReq("sap.context", {
            params: { workspaceRoot: worktreeDir, threadId: "thread-repo" },
            caller: {
              surface: "panel",
              contributionId: "sap",
              workspaceId: worktreeDir,
              threadId: "thread-repo",
            },
          }),
        )
      ).json(),
    ).toEqual({ ok: true, data: null });
    expect(
      await (
        await built.handler(
          rpcReq("sap.attach", {
            params: { workspaceId: wtWsId, profileId: "prof-dev-100" },
            caller: {
              surface: "panel",
              contributionId: "sap",
              workspaceId: wtWsId,
              threadId: "thread-repo",
            },
          }),
        )
      ).json(),
    ).toMatchObject({ ok: false, code: "rpc_error" });
  });

  it("auto-attaches worktrees with idempotency, detach protection, lazy fallback, ProjectionStore lag retry, and symlink roots", async () => {
    const outer = makeRoot();
    const realProjectRoot = NodePath.join(outer, "archive", "go-sap-repo");
    const linkParent = NodePath.join(outer, "work");
    const symlinkProjectRoot = NodePath.join(linkParent, "go-sap-repo");
    const wtAuto = NodePath.join(outer, "wt-auto");
    const wtLazy = NodePath.join(outer, "wt-lazy");
    const wtDelayed = NodePath.join(outer, "wt-delayed");
    const wtMissing = NodePath.join(outer, "wt-missing");
    for (const dir of [realProjectRoot, linkParent, wtAuto, wtLazy, wtDelayed, wtMissing]) {
      NodeFS.mkdirSync(dir, { recursive: true });
    }
    NodeFS.symlinkSync(realProjectRoot, symlinkProjectRoot, "dir");

    const wsAutoId = workspaceIdForPath(canonicalWorkspacePath(wtAuto));
    const wsLazyId = workspaceIdForPath(canonicalWorkspacePath(wtLazy));
    const wsDelayedId = workspaceIdForPath(canonicalWorkspacePath(wtDelayed));

    const subscribed = Promise.withResolvers<(event: SapAdeWorkspaceDomainEvent) => void>();
    const threads: SapAdeThreadRecord[] = [
      {
        id: "thread-auto" as ThreadId,
        projectId: "project-1" as ProjectId,
        title: "Auto WT",
        branch: "feat/auto",
        worktreePath: canonicalWorkspacePath(wtAuto),
        archivedAt: null,
        deletedAt: null,
      },
    ];
    let waitDelayed = false;
    let delayedSeeded = false;

    const built = buildSapTestHandler({
      host: makeTestHost({
        projectRoot: symlinkProjectRoot,
        stateDir: outer,
        secretsDir: outer,
        threads,
        overrides: {
          listActiveThreads: () =>
            Effect.sync(() => {
              const snap = [...threads];
              if (waitDelayed && !delayedSeeded) {
                delayedSeeded = true;
                threads.push({
                  id: "thread-delayed" as ThreadId,
                  projectId: "project-1" as ProjectId,
                  title: "Delayed WT",
                  branch: "feat/delayed",
                  worktreePath: canonicalWorkspacePath(wtDelayed),
                  archivedAt: null,
                  deletedAt: null,
                });
              }
              return snap;
            }),
          findThread: (id) => Effect.sync(() => threads.find((t) => t.id === id) ?? null),
          subscribeWorkspaceEvents: (listener) => Effect.sync(() => subscribed.resolve(listener)),
        },
      }),
      disposers,
    });
    await built.ready();
    const emitWs = await subscribed.promise;
    const readState = async () =>
      (
        (await (await built.handler(rpcReq("sap.test.getState", {}))).json()) as {
          data: {
            attachCalls: Array<{ workspaceId: string; profileId: string }>;
            rejectedAttachCalls: Array<{ workspaceId: string; profileId: string }>;
            receivedRpcCalls: Array<{
              method: string;
              params: Record<string, unknown>;
              caller: Record<string, unknown>;
            }>;
          };
        }
      ).data;

    // 1. Enabling auto-attach via real path (matching symlinked project) attaches wtAuto + materializes skills
    await built.handler(
      rpcReq("sap.projectSettings.set", {
        params: {
          workspaceRoot: realProjectRoot,
          isSapRepository: true,
          defaultProfileId: "prof-dev-100",
          autoAttachWorktrees: true,
        },
      }),
    );
    await expect
      .poll(async () => (await readState()).attachCalls.length, { timeout: 3000 })
      .toBe(1);
    expect((await readState()).attachCalls[0]).toEqual({
      workspaceId: wsAutoId,
      profileId: "prof-dev-100",
    });

    // 2. Manual detach blocks re-attach on repeated workspace.changed
    await built.handler(
      rpcReq("sap.settingsDetach", {
        params: { workspaceId: wsAutoId, profileId: "prof-dev-100", confirmed: true },
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: wsAutoId,
          threadId: "thread-auto",
        },
      }),
    );
    emitWs({
      type: "workspace.changed",
      path: canonicalWorkspacePath(wtAuto),
      threadId: "thread-auto",
      projectId: "project-1",
    });

    // 3. sap.context lazy fallback attaches unbound worktree with canonical caller
    threads.push({
      id: "thread-lazy" as ThreadId,
      projectId: "project-1" as ProjectId,
      title: "Lazy WT",
      branch: "feat/lazy",
      worktreePath: canonicalWorkspacePath(wtLazy),
      archivedAt: null,
      deletedAt: null,
    });
    expect(
      await (
        await built.handler(
          rpcReq("sap.context", {
            params: { workspaceRoot: canonicalWorkspacePath(wtLazy), threadId: "thread-lazy" },
            caller: {
              surface: "panel",
              contributionId: "sap",
              workspaceId: canonicalWorkspacePath(wtLazy),
              threadId: "thread-lazy",
            },
          }),
        )
      ).json(),
    ).toMatchObject({ ok: true, data: { workspaceId: wsLazyId, profile: { id: "prof-dev-100" } } });
    expect(
      (await readState()).receivedRpcCalls.find(
        (c) => c.method === "sap.attach" && c.params.workspaceId === wsLazyId,
      )?.caller,
    ).toMatchObject({ workspaceId: wsLazyId, threadId: "thread-lazy" });

    // 4. ProjectionStore lag retry attaches wtDelayed
    waitDelayed = true;
    emitWs({
      type: "workspace.changed",
      path: canonicalWorkspacePath(wtDelayed),
      threadId: "thread-delayed",
      projectId: "project-1",
    });
    await expect
      .poll(async () => (await readState()).attachCalls.length, { timeout: 3000 })
      .toBe(3);
    expect((await readState()).attachCalls.some((c) => c.workspaceId === wsDelayedId)).toBe(true);

    // 5. Deleted profile error is isolated cleanly
    await built.handler(
      rpcReq("sap.projectSettings.set", {
        params: {
          projectId: "project-1",
          isSapRepository: true,
          defaultProfileId: "prof-deleted",
          autoAttachWorktrees: true,
        },
      }),
    );
    threads.push({
      id: "thread-missing" as ThreadId,
      projectId: "project-1" as ProjectId,
      title: "Missing WT",
      branch: "feat/missing",
      worktreePath: canonicalWorkspacePath(wtMissing),
      archivedAt: null,
      deletedAt: null,
    });
    emitWs({
      type: "workspace.changed",
      path: canonicalWorkspacePath(wtMissing),
      threadId: "thread-missing",
      projectId: "project-1",
    });
    await expect
      .poll(async () => (await readState()).rejectedAttachCalls.length, { timeout: 3000 })
      .toBeGreaterThanOrEqual(1);
    expect((await readState()).rejectedAttachCalls[0]).toMatchObject({ profileId: "prof-deleted" });
    expect((await readState()).attachCalls).toHaveLength(3);
  });

  it("materializes managed skills only on local attached repos/worktrees and enforces materializability guards", async () => {
    const stateDir = makeRoot();
    const projectRoot = makeRoot();
    initGitRepo(projectRoot);
    const canonicalProject = canonicalWorkspacePath(projectRoot);
    const projectWsId = workspaceIdForPath(canonicalProject);

    const built = buildSapTestHandler({
      host: makeTestHost({
        projectRoot,
        stateDir,
        secretsDir: stateDir,
        threads: [
          {
            id: "thread-repo" as ThreadId,
            projectId: "project-1" as ProjectId,
            title: "Local repo",
            branch: "main",
            worktreePath: null,
            archivedAt: null,
            deletedAt: null,
          },
        ],
      }),
      disposers,
    });
    await built.ready();

    const skillPath = NodePath.join(
      canonicalProject,
      ".agents",
      "skills",
      "takt-abap-coding",
      "SKILL.md",
    );
    const repoCaller = {
      surface: "panel",
      contributionId: "sap",
      workspaceId: projectRoot,
      threadId: "thread-repo",
    };

    // Unbound repo is not auto-attached and gets no skills
    await built.handler(
      rpcReq("sap.projectSettings.set", {
        params: {
          projectId: "project-1",
          isSapRepository: true,
          defaultProfileId: "prof-dev-100",
          autoAttachWorktrees: true,
        },
      }),
    );
    await built.handler(
      rpcReq("sap.context", {
        params: { workspaceRoot: projectRoot, threadId: "thread-repo" },
        caller: repoCaller,
      }),
    );
    expect(NodeFS.existsSync(skillPath)).toBe(false);

    // Manual attach materializes skills cleanly without dirtying git status
    await built.handler(
      rpcReq("sap.attach", {
        params: { workspaceId: projectWsId, profileId: "prof-dev-100" },
        caller: repoCaller,
      }),
    );
    expect(NodeFS.existsSync(skillPath)).toBe(true);
    expect(runGit(canonicalProject, ["status", "--porcelain"])).toBe("");

    // Detached context does not re-materialize deleted skills
    NodeFS.unlinkSync(skillPath);
    await built.handler(
      rpcReq("sap.settingsDetach", {
        params: { workspaceId: projectWsId, profileId: "prof-dev-100", confirmed: true },
        caller: repoCaller,
      }),
    );
    await built.handler(
      rpcReq("sap.context", {
        params: { workspaceRoot: projectRoot, threadId: "thread-repo" },
        caller: repoCaller,
      }),
    );
    expect(NodeFS.existsSync(skillPath)).toBe(false);

    // Non-materializable workspace payloads never materialize skills on disk
    for (const [idx, entry] of [
      { kind: "remote", hostId: "local" },
      { kind: "folder", hostId: "local" },
      { kind: "repo", hostId: "ssh-host" },
    ].entries()) {
      const dir = makeRoot();
      initGitRepo(dir);
      await built.handler(
        rpcReq("sap.context", {
          params: {
            mockBoundWorkspace: {
              workspaceId: `wt:skip-${idx}`,
              bound: true,
              profile: { id: "prof-dev-100", system: "dev-100", client: "100" },
              workspace: { id: `wt:skip-${idx}`, path: dir, ...entry },
            },
          },
        }),
      );
      expect(NodeFS.existsSync(NodePath.join(dir, ".agents"))).toBe(false);
    }

    // Pure guard checks
    expect(isMaterializableWorkspace({ kind: "worktree", hostId: "local" })).toBe(true);
    expect(isMaterializableWorkspace({ kind: "repo" })).toBe(true);
    expect(isMaterializableWorkspace({ kind: "remote", hostId: "local" })).toBe(false);
    expect(isMaterializableWorkspace({ kind: "repo", hostId: "ssh-host" })).toBe(false);
    expect(isMaterializableWorkspace(null)).toBe(false);
    expect(
      isMaterializableSapContextWorkspace(
        { kind: "remote", hostId: "local" },
        { kind: "worktree", hostId: "local" },
      ),
    ).toBe(false);
    expect(
      isMaterializableSapContextWorkspace(
        { kind: "repo", hostId: "local" },
        { kind: "remote", hostId: "ssh-host" },
      ),
    ).toBe(true);
    expect(isMaterializableSapContextWorkspace(null, { kind: "repo", hostId: "local" })).toBe(true);
    expect(isMaterializableSapContextWorkspace(null, { kind: "repo", hostId: "ssh-host" })).toBe(
      false,
    );
  });

  it("returns rpc_error FRAME_TOO_LARGE on oversized Go host response", async () => {
    const root = makeRoot();
    const built = buildSapTestHandler({
      host: makeTestHost({ projectRoot: root }),
      options: {
        goHost: writeMockGoDaemon(root, { initTools: DYNAMIC_TOOLS, maxFrameBytes: 4096 }),
      },
      disposers,
    });
    await built.ready();
    expect(
      await (await built.handler(rpcReq("sap.test.oversizedResponse", {}))).json(),
    ).toMatchObject({ ok: false, error: expect.stringContaining("FRAME_TOO_LARGE") });
  });

  it.live(
    "resolves real sap-ade-sidecar sap.context & sap.attachmentOptions from web payloads",
    () =>
      Effect.gen(function* () {
        const realSidecar = resolveSapAdeSidecar({
          platform: yield* HostProcess.Platform,
          arch: yield* HostProcess.Architecture,
          env: yield* HostProcess.Environment,
        });
        if (skipWhenSidecarUnavailable(realSidecar.available)) return;

        const projectRoot = makeRoot();
        const wtDir = NodePath.join(projectRoot, "wt-real");
        NodeFS.mkdirSync(wtDir, { recursive: true });
        const wtWsId = workspaceIdForPath(canonicalWorkspacePath(wtDir));

        const built = buildSapTestHandler({
          host: makeTestHost({
            projectRoot,
            threads: [
              {
                id: "thread-real-wt" as ThreadId,
                projectId: "project-1" as ProjectId,
                title: "Real WT",
                branch: "feat/real",
                worktreePath: wtDir,
                archivedAt: null,
                deletedAt: null,
              },
            ],
          }),
          options: { goHost: { executable: realSidecar.executable } },
          disposers,
        });
        yield* Effect.promise(() => built.ready());

        const caller = {
          surface: "panel",
          contributionId: "sap",
          workspaceId: wtDir,
          threadId: "thread-real-wt",
        };
        expect(
          yield* Effect.promise(async () =>
            (
              await built.handler(
                rpcReq("sap.context", {
                  params: { workspaceRoot: wtDir, threadId: "thread-real-wt" },
                  caller,
                }),
              )
            ).json(),
          ),
        ).toMatchObject({ ok: true, data: { workspaceId: wtWsId, name: "Real WT" } });
        expect(
          yield* Effect.promise(async () =>
            (
              await built.handler(
                rpcReq("sap.attachmentOptions", { params: { workspaceId: wtWsId }, caller }),
              )
            ).json(),
          ),
        ).toEqual({ ok: true, data: [] });
      }),
  );
});

it.live("forwards Go host push notifications & deferred openSapView over /ws/sap-ade", () =>
  Effect.gen(function* () {
    const projectRoot = makeRoot();
    const goHost = writeMockGoDaemon(projectRoot);
    const host = makeTestHost({ projectRoot });
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* Layer.build(
          HttpRouter.serve(
            makeSapAdeHttpLayer({ goHost, wsPingIntervalMs: 60_000 }).pipe(
              Layer.provide(sapFlagsLayer(true)),
              Layer.provide(Layer.succeed(SapAdeHostServices, host)),
            ),
            { disableLogger: true, disableListenLog: true },
          ),
        );
        const addr = (yield* HttpServer.HttpServer).address as NetAddress.InetAddress;
        const h = addr._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
        const ws = openTestWs(`ws://${h}:${addr.port}/ws/sap-ade`);
        yield* Effect.promise(() => ws.opened).pipe(Effect.timeout("5 seconds"));
        expect(yield* Effect.promise(ws.next).pipe(Effect.timeout("5 seconds"))).toMatchObject({
          type: "ready",
          canOperate: true,
        });

        const base = `http://${h}:${addr.port}/api/sap-ade/rpc`;
        expect(
          (yield* Effect.promise(() =>
            fetch(`${base}/sap.test.emitEvents`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ params: { workspaceId: "wt-ws" } }),
            }),
          )).status,
        ).toBe(200);

        const received = new Map<string, Array<Record<string, unknown>>>();
        for (let i = 0; i < 8; i += 1) {
          const frame = yield* Effect.promise(ws.next).pipe(Effect.timeout("5 seconds"));
          const list = received.get(String(frame.topic)) ?? [];
          list.push(frame.payload as Record<string, unknown>);
          received.set(String(frame.topic), list);
        }
        expect(received.get("sap.operations.progress")?.[0]).toMatchObject({
          workspaceId: "wt-ws",
          pct: 50,
        });
        expect(received.get("sap.notification")?.[0]).toMatchObject({
          title: "SAP Notice",
          tone: "success",
        });
        expect(received.get("sap.status.changed")).toHaveLength(3);
        expect(received.get("sap.panel.open")?.[0]).toMatchObject({ panel: "operations" });
        expect(received.get("sap.openLocalFile")?.[0]).toMatchObject({
          relativePath: "src/zcl_demo.clas.abap",
        });
        expect(received.get("sap.view.opened")?.[0]).toMatchObject({
          viewKind: "diff",
          token: "tok-1",
        });

        // Failed deferred openView must NOT emit; successful deferred openView emits after RPC settles
        const failRes = yield* Effect.promise(() =>
          fetch(`${base}/sap.test.openViewDeferred`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              params: { workspaceId: "wt-ws", token: "tok-fail", fail: true },
            }),
          }),
        );
        expect(yield* Effect.promise(() => failRes.json())).toMatchObject({
          ok: false,
          code: "rpc_error",
        });

        const okRes = yield* Effect.promise(() =>
          fetch(`${base}/sap.test.openViewDeferred`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ params: { workspaceId: "wt-ws", token: "tok-ok" } }),
          }),
        );
        expect(yield* Effect.promise(() => okRes.json())).toMatchObject({
          ok: true,
          data: { token: "tok-ok" },
        });
        expect(yield* Effect.promise(ws.next).pipe(Effect.timeout("5 seconds"))).toMatchObject({
          topic: "sap.view.opened",
          payload: { token: "tok-ok" },
        });
        yield* Effect.promise(() => ws.close()).pipe(Effect.timeout("5 seconds"));
      }),
    );
  }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
