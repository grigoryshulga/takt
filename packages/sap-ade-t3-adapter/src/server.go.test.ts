// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect -- Go host engine integration tests.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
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
    description: "Read",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "sap_dynamic_write",
    description: "Write",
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

const makeRoot = () => {
  const dir = makeTestTempDir("sap-ade-server-go-");
  tempDirs.push(dir);
  return dir;
};
const initGitRepo = (dir: string) =>
  NodeFS.cpSync(gitTemplateDir, dir, { recursive: true, force: true });
const rpcJson = async (
  built: ReturnType<typeof buildSapTestHandler>,
  method: string,
  body: unknown = {},
) => (await built.handler(rpcReq(method, body))).json();
const mkThread = (
  id: string,
  worktreePath: string | null,
  extra?: Partial<SapAdeThreadRecord>,
): SapAdeThreadRecord => ({
  id: id as ThreadId,
  projectId: "project-1" as ProjectId,
  title: id,
  branch: worktreePath ? "feat/sap" : "main",
  worktreePath,
  archivedAt: null,
  deletedAt: null,
  ...extra,
});

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
  registerActiveSapAdeMcpBridge(undefined);
  setSapAdeMcpEnabled(true);
  for (const dir of tempDirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

describe("SAP ADE HTTP layer (Go host engine)", () => {
  it("runs on Go engine without legacy sqlite/settings, enforces rpcManifest, warns on SAP_ADE_ENGINE=js, and handles FRAME_TOO_LARGE", async () => {
    expect([
      resolveSapAdeEngineMode(),
      resolveSapAdeEngineMode({ SAP_ADE_ENGINE: " GO " }),
      resolveSapAdeEngineMode({ SAP_ADE_ENGINE: "js" }),
    ]).toEqual(["go", "go", "go"]);

    const warnings: string[] = [];
    const root = makeRoot();
    const roBuilt = buildSapTestHandler({
      host: makeTestHost({ projectRoot: root, canOperate: false }),
      options: {
        goHost: writeMockGoDaemon(root, { initTools: DYNAMIC_TOOLS, maxFrameBytes: 4096 }),
      },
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
    expect(await rpcJson(roBuilt, "sap.custom.read", { params: { ping: 1 } })).toEqual({
      ok: true,
      data: { custom: true, echo: { ping: 1 } },
    });
    const attRes = await roBuilt.handler(rpcReq("sap.attach", {}));
    expect(attRes.status).toBe(403);
    expect(await attRes.json()).toMatchObject({
      code: "insufficient_scope",
      requiredScope: AuthOrchestrationOperateScope,
    });
    expect((await roBuilt.handler(rpcReq("sap.compare", {}))).status).toBe(404);
    expect(await rpcJson(roBuilt, "sap.test.oversizedResponse")).toMatchObject({
      ok: false,
      error: expect.stringContaining("FRAME_TOO_LARGE"),
    });
  });

  it("runs host post-hooks, rejects legacy sap.taskClose.*, forwards workspace events, and enforces dynamic MCP + settings toggles", async () => {
    const projectRoot = makeRoot();
    const worktreeDir = NodePath.join(projectRoot, "wt-jira");
    NodeFS.mkdirSync(worktreeDir, { recursive: true });
    const profileDir = NodePath.join(projectRoot, "providers", "antigravity", "profile-hash");
    NodeFS.mkdirSync(NodePath.join(profileDir, "config"), { recursive: true, mode: 0o700 });
    const wsId = workspaceIdForPath(canonicalWorkspacePath(worktreeDir));

    const linked: Array<{ transportNumber: string; transportText: string }> = [];
    const subscribed = Promise.withResolvers<(e: SapAdeWorkspaceDomainEvent) => void>();
    const built = buildSapTestHandler({
      host: makeTestHost({
        projectRoot,
        threads: [
          mkThread("thread-1", worktreeDir, {
            issues: [{ tracker: "jira", displayKey: "LT-42", title: "Billing fix" }],
          }),
        ],
        overrides: {
          subscribeWorkspaceEvents: (l) => Effect.sync(() => subscribed.resolve(l)),
          linkTransportJiraIssue: (i) =>
            Effect.sync(() => {
              linked.push({ transportNumber: i.transportNumber, transportText: i.transportText });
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
      await rpcJson(built, "sap.projectSettings.set", {
        params: {
          workspaceRoot: worktreeDir,
          isSapRepository: true,
          defaultProfileId: "prof-dev-100",
          autoAttachWorktrees: false,
        },
        caller,
      }),
    ).toMatchObject({ ok: true, data: { isSapRepository: true } });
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
      await rpcJson(built, "sap.context", {
        params: { workspaceId: wsId, worktreePath: worktreeDir },
        caller,
      }),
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
    expect(linked).toEqual([
      { transportNumber: "DEVK900777", transportText: "LT-42 Billing transport" },
    ]);
    expect(
      await rpcJson(built, "sap.pr.list", { params: { workspaceId: wsId }, caller }),
    ).toMatchObject({ ok: true, data: { prs: [] } });
    for (const removed of [
      "sap.taskClose.prepare",
      "sap.taskClose.get",
      "sap.taskClose.postToJira",
    ])
      expect((await built.handler(rpcReq(removed, { params: { workspaceId: wsId } }))).status).toBe(
        404,
      );

    const pluginPath = NodePath.join(profileDir, "config", "plugins", "sap-ade", "mcp_config.json");
    const token = getActiveSapAdeMcpBridge()!.token;
    expect(NodeFS.existsSync(pluginPath)).toBe(true);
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
    expect([
      isSapAdeMcpEnabled(),
      getActiveSapAdeMcpBridge()?.roleProfile,
      NodeFS.existsSync(pluginPath),
    ]).toEqual([false, "read-only", false]);
    await built.handler(
      rpcReq("sap.test.emitSettingsChanged", {
        params: { key: "agentMcp", agentMcp: true, mcpRoleProfile: "full" },
      }),
    );
    expect([
      isSapAdeMcpEnabled(),
      getActiveSapAdeMcpBridge()?.roleProfile,
      NodeFS.existsSync(pluginPath),
    ]).toEqual([true, undefined, true]);

    const wtPath = NodePath.join(projectRoot, "wt-events");
    const expectedWsId = workspaceIdForPath(canonicalWorkspacePath(wtPath));
    emitWsEvent({ type: "workspace.changed", path: wtPath, threadId: "thread-evt" });
    emitWsEvent({ type: "workspace.removed", path: wtPath, threadId: "thread-evt" });
    expect(await rpcJson(built, "sap.test.getState")).toMatchObject({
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
    const [projectWsId, wtWsId] = [
      workspaceIdForPath(canonicalWorkspacePath(projectRoot)),
      workspaceIdForPath(canonicalWorkspacePath(worktreeDir)),
    ];

    const built = buildSapTestHandler({
      host: makeTestHost({
        projectRoot,
        threads: [
          mkThread("thread-wt", worktreeDir, {
            issues: [{ tracker: "jira", displayKey: "LT-100", title: "Sales" }],
          }),
          mkThread("thread-repo", null),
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
      await rpcJson(built, "sap.context", {
        params: { workspaceRoot: worktreeDir, threadId: "thread-wt" },
        caller: wtCaller,
      }),
    ).toMatchObject({ ok: true, data: { workspaceId: wtWsId } });
    const abapSkill = NodePath.join(
      worktreeDir,
      ".agents",
      "skills",
      "takt-abap-coding",
      "SKILL.md",
    );
    expect(NodeFS.existsSync(abapSkill)).toBe(false);
    expect(
      await rpcJson(built, "sap.settings", {
        params: { workspaceId: worktreeDir },
        caller: wtCaller,
      }),
    ).toMatchObject({ ok: true, data: { profiles: [{ id: "prof-dev-100" }] } });
    expect(
      await rpcJson(built, "sap.attach", {
        params: { workspaceId: wtWsId, profileId: "prof-dev-100" },
        caller: wtCaller,
      }),
    ).toMatchObject({ ok: true, data: { workspaceId: wtWsId } });
    // Non-SAP repository must NOT materialize SAP ADE skills on attach.
    expect(NodeFS.existsSync(abapSkill)).toBe(false);
    expect(
      await rpcJson(built, "sap.projectSettings.set", {
        params: {
          workspaceRoot: projectRoot,
          isSapRepository: true,
          defaultProfileId: "prof-dev-100",
          autoAttachWorktrees: false,
        },
        caller: wtCaller,
      }),
    ).toMatchObject({ ok: true, data: { isSapRepository: true } });
    expect(
      await rpcJson(built, "sap.context", {
        params: { workspaceRoot: worktreeDir, threadId: "thread-wt" },
        caller: wtCaller,
      }),
    ).toMatchObject({
      ok: true,
      data: { workspaceId: wtWsId, issues: [{ displayKey: "LT-100" }] },
    });
    expect(NodeFS.existsSync(abapSkill)).toBe(true);
    NodeFS.unlinkSync(abapSkill);
    expect(
      await rpcJson(built, "sap.context", {
        params: { workspaceRoot: worktreeDir, threadId: "thread-wt" },
        caller: wtCaller,
      }),
    ).toMatchObject({
      ok: true,
      data: { workspaceId: wtWsId, issues: [{ displayKey: "LT-100" }] },
    });
    expect(NodeFS.existsSync(abapSkill)).toBe(true);
    expect(
      await rpcJson(built, "sap.context", {
        params: { workspaceRoot: projectRoot, threadId: "thread-repo" },
      }),
    ).toMatchObject({ ok: true, data: { workspaceId: projectWsId } });
    expect(
      await rpcJson(built, "sap.context", {
        params: { workspaceRoot: worktreeDir, threadId: "thread-repo" },
        caller: { ...wtCaller, threadId: "thread-repo" },
      }),
    ).toEqual({ ok: true, data: null });
    expect(
      await rpcJson(built, "sap.attach", {
        params: { workspaceId: wtWsId, profileId: "prof-dev-100" },
        caller: { ...wtCaller, workspaceId: wtWsId, threadId: "thread-repo" },
      }),
    ).toMatchObject({ ok: false, code: "rpc_error" });
  });

  it("auto-attaches worktrees with idempotency, detach protection, lazy fallback, ProjectionStore lag retry, and symlink roots", async () => {
    const outer = makeRoot();
    const [realProjectRoot, linkParent, wtAuto, wtLazy, wtDelayed, wtMissing] = [
      NodePath.join(outer, "archive", "go-sap-repo"),
      NodePath.join(outer, "work"),
      NodePath.join(outer, "wt-auto"),
      NodePath.join(outer, "wt-lazy"),
      NodePath.join(outer, "wt-delayed"),
      NodePath.join(outer, "wt-missing"),
    ];
    for (const d of [realProjectRoot, linkParent, wtAuto, wtLazy, wtDelayed, wtMissing])
      NodeFS.mkdirSync(d, { recursive: true });
    const symlinkProjectRoot = NodePath.join(linkParent, "go-sap-repo");
    NodeFS.symlinkSync(realProjectRoot, symlinkProjectRoot, "dir");

    const [wsAutoId, wsLazyId, wsDelayedId] = [wtAuto, wtLazy, wtDelayed].map((p) =>
      workspaceIdForPath(canonicalWorkspacePath(p)),
    );
    const subscribed = Promise.withResolvers<(e: SapAdeWorkspaceDomainEvent) => void>();
    const threads: SapAdeThreadRecord[] = [mkThread("thread-auto", canonicalWorkspacePath(wtAuto))];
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
                threads.push(mkThread("thread-delayed", canonicalWorkspacePath(wtDelayed)));
              }
              return snap;
            }),
          findThread: (id) => Effect.sync(() => threads.find((t) => t.id === id) ?? null),
          subscribeWorkspaceEvents: (l) => Effect.sync(() => subscribed.resolve(l)),
        },
      }),
      disposers,
    });
    await built.ready();
    const emitWs = await subscribed.promise;
    const readState = async () =>
      (
        (await rpcJson(built, "sap.test.getState")) as {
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

    threads.push(mkThread("thread-lazy", canonicalWorkspacePath(wtLazy)));
    expect(
      await rpcJson(built, "sap.context", {
        params: { workspaceRoot: canonicalWorkspacePath(wtLazy), threadId: "thread-lazy" },
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: canonicalWorkspacePath(wtLazy),
          threadId: "thread-lazy",
        },
      }),
    ).toMatchObject({ ok: true, data: { workspaceId: wsLazyId, profile: { id: "prof-dev-100" } } });
    expect(
      (await readState()).receivedRpcCalls.find(
        (c) => c.method === "sap.attach" && c.params.workspaceId === wsLazyId,
      )?.caller,
    ).toMatchObject({ workspaceId: wsLazyId, threadId: "thread-lazy" });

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
    threads.push(mkThread("thread-missing", canonicalWorkspacePath(wtMissing)));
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
    const [stateDir, projectRoot] = [makeRoot(), makeRoot()];
    initGitRepo(projectRoot);
    const canonicalProject = canonicalWorkspacePath(projectRoot);
    const projectWsId = workspaceIdForPath(canonicalProject);
    const built = buildSapTestHandler({
      host: makeTestHost({
        projectRoot,
        stateDir,
        secretsDir: stateDir,
        threads: [mkThread("thread-repo", null)],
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

    await built.handler(
      rpcReq("sap.attach", {
        params: { workspaceId: projectWsId, profileId: "prof-dev-100" },
        caller: repoCaller,
      }),
    );
    expect(NodeFS.existsSync(skillPath)).toBe(true);
    expect(runGit(canonicalProject, ["status", "--porcelain"])).toBe("");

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

    expect([
      isMaterializableWorkspace({ kind: "worktree", hostId: "local" }),
      isMaterializableWorkspace({ kind: "repo" }),
      isMaterializableWorkspace({ kind: "remote", hostId: "local" }),
      isMaterializableWorkspace({ kind: "repo", hostId: "ssh-host" }),
      isMaterializableWorkspace(null),
      isMaterializableSapContextWorkspace(
        { kind: "remote", hostId: "local" },
        { kind: "worktree", hostId: "local" },
      ),
      isMaterializableSapContextWorkspace(
        { kind: "repo", hostId: "local" },
        { kind: "remote", hostId: "ssh-host" },
      ),
      isMaterializableSapContextWorkspace(null, { kind: "repo", hostId: "local" }),
      isMaterializableSapContextWorkspace(null, { kind: "repo", hostId: "ssh-host" }),
    ]).toEqual([true, true, false, false, false, false, true, true, false]);
  });

  it.live("resolves real sap-ade-sidecar sap.context & sap.pr.list from web payloads", () =>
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
          threads: [mkThread("thread-real-wt", wtDir, { title: "Real WT" })],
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
        yield* Effect.promise(() =>
          rpcJson(built, "sap.context", {
            params: { workspaceRoot: wtDir, threadId: "thread-real-wt" },
            caller,
          }),
        ),
      ).toMatchObject({ ok: true, data: { workspaceId: wtWsId, name: "Real WT" } });
      expect(
        yield* Effect.promise(() =>
          rpcJson(built, "sap.pr.list", { params: { workspaceId: wtWsId }, caller }),
        ),
      ).toMatchObject({ ok: true, data: { prs: [] } });
      const removedRes = yield* Effect.promise(() =>
        built.handler(rpcReq("sap.attachmentOptions", { params: { workspaceId: wtWsId }, caller })),
      );
      expect(removedRes.status).toBe(404);
      expect(yield* Effect.promise(() => removedRes.json())).toMatchObject({
        ok: false,
        code: "not_found",
      });
    }),
  );
});

it.live("forwards Go host push notifications & deferred openSapView over /ws/sap-ade", () =>
  Effect.gen(function* () {
    const projectRoot = makeRoot();
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* Layer.build(
          HttpRouter.serve(
            makeSapAdeHttpLayer({
              goHost: writeMockGoDaemon(projectRoot),
              wsPingIntervalMs: 60_000,
            }).pipe(
              Layer.provide(sapFlagsLayer(true)),
              Layer.provide(Layer.succeed(SapAdeHostServices, makeTestHost({ projectRoot }))),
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

        const postRpc = (method: string, params: Record<string, unknown>) =>
          Effect.promise(async () =>
            (
              await fetch(`http://${h}:${addr.port}/api/sap-ade/rpc/${method}`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ params }),
              })
            ).json(),
          );

        expect(yield* postRpc("sap.test.emitEvents", { workspaceId: "wt-ws" })).toMatchObject({
          ok: true,
        });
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

        expect(
          yield* postRpc("sap.test.openViewDeferred", {
            workspaceId: "wt-ws",
            token: "tok-fail",
            fail: true,
          }),
        ).toMatchObject({ ok: false, code: "rpc_error" });
        expect(
          yield* postRpc("sap.test.openViewDeferred", { workspaceId: "wt-ws", token: "tok-ok" }),
        ).toMatchObject({ ok: true, data: { token: "tok-ok" } });
        expect(yield* Effect.promise(ws.next).pipe(Effect.timeout("5 seconds"))).toMatchObject({
          topic: "sap.view.opened",
          payload: { token: "tok-ok" },
        });
        yield* Effect.promise(() => ws.close()).pipe(Effect.timeout("5 seconds"));
      }),
    );
  }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
