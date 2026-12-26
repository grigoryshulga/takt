// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect -- Adapter HTTP/WS/MCP route tests against mock Go host daemon.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServer } from "effect/http";
import type * as NetAddress from "effect/net/NetAddress";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "@effect/vitest";

import { SapAdeHostServices } from "./hostServices.ts";
import { getActiveSapAdeMcpBridge, registerActiveSapAdeMcpBridge } from "./mcpSeam.ts";
import {
  SAP_ADE_AGENT_TOOLS,
  SAP_ADE_PASSTHROUGH_TOOLS,
  SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS,
} from "./mcpToolCatalog.ts";
import { canonicalWorkspacePath } from "./ports/workspaceT3.ts";
import { getActiveSapPrBridge, type SapPrBridgeEvent } from "./prBridge.ts";
import { SAP_ADE_VERSION, makeSapAdeHttpLayer } from "./server.ts";
import {
  buildSapTestHandler,
  makeTestHost,
  mcpReq,
  openTestWs,
  rpcReq,
  sapFlagsLayer,
  writeMockGoDaemon,
  type TestHostState,
} from "./testing/serverTestHarness.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const LEGACY_TEST_TIER = ["Q", "A", "S"].join("");
const tempDirs: string[] = [];
const disposers: Array<() => Promise<void>> = [];

const makeRoot = (): string => {
  const dir = makeTestTempDir("sap-ade-server-");
  tempDirs.push(dir);
  return dir;
};

afterEach(async () => {
  const hadDisposers = disposers.length > 0;
  for (const dispose of disposers.splice(0)) await dispose();
  if (hadDisposers) registerActiveSapAdeMcpBridge(undefined);
  for (const dir of tempDirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

describe("SAP ADE HTTP layer", () => {
  let sharedRoot = "";
  let sharedBuilt!: ReturnType<typeof buildSapTestHandler>;
  let sharedBridge: ReturnType<typeof getActiveSapAdeMcpBridge>;
  const hostState: TestHostState = {
    authenticated: true,
    canOperate: true,
    secretStoreAvailable: true,
    threadArchivedAt: null,
  };

  beforeAll(async () => {
    sharedRoot = makeTestTempDir("sap-ade-server-shared-");
    const host = makeTestHost({ projectRoot: sharedRoot, state: hostState });
    const goHost = writeMockGoDaemon(sharedRoot, { contextReturnsBoundFalse: true });
    sharedBuilt = buildSapTestHandler({ host, options: { goHost } });
    await sharedBuilt.ready();
    sharedBridge = getActiveSapAdeMcpBridge();
  });

  beforeEach(() => {
    hostState.authenticated = true;
    hostState.canOperate = true;
    hostState.secretStoreAvailable = true;
    hostState.threadArchivedAt = null;
    registerActiveSapAdeMcpBridge(sharedBridge);
  });

  afterAll(async () => {
    await sharedBuilt.dispose();
    registerActiveSapAdeMcpBridge(undefined);
    if (sharedRoot) NodeFS.rmSync(sharedRoot, { recursive: true, force: true });
  });

  it("mounts nothing while feature flag is off, serves health with secretProtection, and enforces auth & scopes", async () => {
    const offBuilt = buildSapTestHandler({
      enabled: false,
      host: makeTestHost({ projectRoot: makeRoot() }),
      disposers,
    });
    await offBuilt.ready();
    expect(
      (await offBuilt.handler(new Request("http://localhost/api/sap-ade/health"))).status,
    ).toBe(404);

    hostState.canOperate = false;
    const healthRes = await sharedBuilt.handler(new Request("http://localhost/api/sap-ade/health"));
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toMatchObject({
      ok: true,
      enabled: true,
      version: SAP_ADE_VERSION,
      canOperate: false,
      secretProtection: { protected: true, backend: "safeStorage" },
      goSidecar: { available: true },
    });

    hostState.secretStoreAvailable = false;
    expect(
      await (await sharedBuilt.handler(new Request("http://localhost/api/sap-ade/health"))).json(),
    ).toMatchObject({ secretProtection: { protected: false, backend: "none" } });

    hostState.authenticated = false;
    expect(
      (await sharedBuilt.handler(new Request("http://localhost/api/sap-ade/health"))).status,
    ).toBe(401);
    expect((await sharedBuilt.handler(rpcReq("sap.context", {}))).status).toBe(401);

    hostState.authenticated = true;
    hostState.canOperate = false;
    expect(await (await sharedBuilt.handler(rpcReq("sap.context", { params: {} }))).json()).toEqual(
      { ok: true, data: { bound: false } },
    );
    const forbidden = await sharedBuilt.handler(rpcReq("sap.create", { params: {} }));
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({
      ok: false,
      code: "insufficient_scope",
      requiredScope: AuthOrchestrationOperateScope,
    });

    hostState.canOperate = true;
    expect(await (await sharedBuilt.handler(rpcReq("sap.create", { params: {} }))).json()).toEqual({
      ok: true,
      data: { created: true },
    });
  });

  it("collects anonymized sap.diagnostics.collect under read-only scope and degrades when sidecar exits", async () => {
    const auditDir = NodePath.join(sharedRoot, "sap-ade");
    const auditPath = NodePath.join(auditDir, "audit.jsonl");
    NodeFS.mkdirSync(auditDir, { recursive: true });
    NodeFS.writeFileSync(
      auditPath,
      JSON.stringify({
        timestamp: "2026-12-17T09:10:00Z",
        kind: "publish",
        outcome: "error",
        errorCode: "ERR_TIMEOUT",
        errorMessage: `Timeout https://s4d.corp.example.com sap-client=800 ${LEGACY_TEST_TIER} /home/devuser/x`,
        system: "S4D",
        client: "800",
      }),
    );
    hostState.canOperate = false;
    try {
      const body = (await (
        await sharedBuilt.handler(rpcReq("sap.diagnostics.collect", { params: {} }))
      ).json()) as { ok: boolean; data: { sidecar: unknown; recentErrors: unknown } };
      expect(body.ok).toBe(true);
      expect(body.data.sidecar).toEqual({ available: true, version: "0.8.0-mock" });
      expect(body.data.recentErrors).toEqual([
        {
          timestamp: "2026-12-17T09:10:00Z",
          kind: "publish",
          code: "ERR_TIMEOUT",
          message: "Timeout [url] [client] TEST [path]",
        },
      ]);
      expect(JSON.stringify(body)).not.toMatch(
        new RegExp(`example\\.com|800|${LEGACY_TEST_TIER}|devuser|S4D`),
      );
      expect(JSON.stringify(body)).not.toContain(sharedRoot);
    } finally {
      NodeFS.rmSync(auditPath, { force: true });
    }

    const root = makeRoot();
    const exitingBuilt = buildSapTestHandler({
      host: makeTestHost({ projectRoot: root, canOperate: false }),
      options: { goHost: writeMockGoDaemon(root, { exitOnMethod: "sap.settings" }) },
      disposers,
    });
    await exitingBuilt.ready();
    const degraded = (await (
      await exitingBuilt.handler(rpcReq("sap.diagnostics.collect", { params: {} }))
    ).json()) as {
      ok: boolean;
      data: { sidecar: unknown; profiles: { available: boolean }; markdown: string };
    };
    expect(degraded.ok).toBe(true);
    expect(degraded.data.sidecar).toEqual({ available: false, version: null });
    expect(degraded.data.profiles.available).toBe(false);
    expect(degraded.data.markdown).toContain("Sidecar: недоступен");
  });

  it("preserves stateful review/reconcile envelopes and validates HTTP method/body limits", async () => {
    expect(
      await (await sharedBuilt.handler(rpcReq("sap.diff.refresh", { params: {} }))).json(),
    ).toEqual({
      ok: false,
      code: "rpc_error",
      error: "Uncertain SAP state.",
      reviewState: "unknown",
    });

    expect(
      await (
        await sharedBuilt.handler(rpcReq("sap.agent.prepareReview", { params: { id: "rev-1" } }))
      ).json(),
    ).toMatchObject({
      ok: false,
      code: "SAP_OPERATION_UNRESOLVED",
      details: { blocker: { id: "plan-blocker-42", state: "unknown", uncertainStepIndex: 1 } },
    });

    expect(
      await (
        await sharedBuilt.handler(rpcReq("sap.agent.submitReview", { params: { id: "rev-1" } }))
      ).json(),
    ).toEqual({
      ok: false,
      code: "rpc_error",
      error: "Activation timeout in DEV.",
      reviewState: "unknown",
    });

    expect(
      await (
        await sharedBuilt.handler(
          rpcReq("sap.agent.reconcileReview", { params: { id: "rev-unknown" } }),
        )
      ).json(),
    ).toEqual({ ok: true, data: { state: "unknown", diagnostic: "Unconfirmed state." } });
    expect(
      await (
        await sharedBuilt.handler(
          rpcReq("sap.agent.reconcileReview", { params: { id: "rev-pending" } }),
        )
      ).json(),
    ).toMatchObject({ ok: true, data: { state: "pending", notSubmitted: true, canPrepare: true } });

    expect(
      await (await sharedBuilt.handler(rpcReq("sap.diff.approve", { params: {} }))).json(),
    ).toMatchObject({
      ok: true,
      data: { state: "partial_stopped", failedStepIndex: 1, task: "DEVK900123" },
    });
    expect(
      await (await sharedBuilt.handler(rpcReq("sap.agent.dismiss", { params: {} }))).json(),
    ).toEqual({ ok: true, data: { ok: true } });

    expect((await sharedBuilt.handler(rpcReq("sap.notReal", {}))).status).toBe(404);
    expect((await sharedBuilt.handler(rpcReq("sap.context", ["bad"]))).status).toBe(400);
    expect(
      (
        await sharedBuilt.handler(
          rpcReq("sap.context", { params: { huge: "x".repeat(2_200_000) } }),
        )
      ).status,
    ).toBe(413);
  });

  it("enforces MCP origin, worktree, archived-thread, notification, and role-profile security", async () => {
    const token = getActiveSapAdeMcpBridge()!.token;
    expect(
      (
        await sharedBuilt.handler(
          new Request("http://localhost/mcp/sap-ade", {
            method: "POST",
            headers: { origin: "https://evil.example", "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
          }),
        )
      ).status,
    ).toBe(403);

    const init = await sharedBuilt.handler(
      mcpReq(token, sharedRoot, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      }),
    );
    expect(init.status).toBe(200);
    expect(await init.json()).toMatchObject({ result: { serverInfo: { name: "sap-ade" } } });

    expect(
      (
        await sharedBuilt.handler(
          mcpReq("provider-token", undefined, {
            jsonrpc: "2.0",
            method: "notifications/initialized",
          }),
        )
      ).status,
    ).toBe(202);
    expect(
      (
        await sharedBuilt.handler(
          mcpReq(token, "/tmp/not-registered-worktree", { jsonrpc: "2.0", id: 2, method: "ping" }),
        )
      ).status,
    ).toBe(403);

    hostState.threadArchivedAt = "2026-01-01T00:00:00.000Z";
    expect(
      (
        await sharedBuilt.handler(
          mcpReq("provider-token", undefined, { jsonrpc: "2.0", id: 3, method: "ping" }),
        )
      ).status,
    ).toBe(403);
    hostState.threadArchivedAt = null;

    expect(
      (
        await sharedBuilt.handler(
          mcpReq(
            token,
            sharedRoot,
            { jsonrpc: "2.0", id: 4, method: "tools/list" },
            {},
            "http://localhost/mcp/sap-ade?profile=unknown-role",
          ),
        )
      ).status,
    ).toBe(400);
  });

  it("filters dynamic passthrough tools across all 4 role profiles and blocks disallowed calls", async () => {
    const projectRoot = makeRoot();
    const passthrough = SAP_ADE_PASSTHROUGH_TOOLS.map((name) => ({
      name,
      description: `Dynamic ${name}`,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS[name],
    }));
    const built = buildSapTestHandler({
      host: makeTestHost({ projectRoot }),
      options: {
        goHost: writeMockGoDaemon(projectRoot, {
          initTools: SAP_ADE_AGENT_TOOLS,
          listTools: [...SAP_ADE_AGENT_TOOLS, ...passthrough],
        }),
      },
      disposers,
    });
    await built.ready();
    const token = getActiveSapAdeMcpBridge()!.token;

    const callMcp = async (body: Record<string, unknown>, profile: string) => {
      const res = await built.handler(
        mcpReq(token, projectRoot, body, { "x-sap-ade-mcp-profile": profile }),
      );
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result?: {
          tools?: ReadonlyArray<{ name: string }>;
          structuredContent?: { tool?: string; ok?: boolean };
        };
        error?: { code?: number; message?: string };
      };
    };

    for (const [profile, expectedCount, mustHave, mustLack] of [
      ["full", 65, ["sap_call_abap", "sap_list_dumps"], []],
      [
        "read-only",
        52,
        ["sap_context_pack", "sap_list_dumps", "state_get"],
        ["state_cas", "sap_call_abap", "sap_checkout"],
      ],
      ["abap-author", 60, ["sap_call_abap", "sap_list_dumps"], []],
      [
        "cts-ops",
        22,
        ["sap_system_info", "sap_transport_import_history"],
        ["sap_list_dumps", "sap_call_abap"],
      ],
    ] as const) {
      const listed = await callMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, profile);
      const names = new Set(listed.result?.tools?.map((t) => t.name) ?? []);
      expect(names.size, profile).toBe(expectedCount);
      for (const name of mustHave) expect(names.has(name), `${profile} +${name}`).toBe(true);
      for (const name of mustLack) expect(names.has(name), `${profile} -${name}`).toBe(false);
    }

    for (const [profile, tool] of [
      ["read-only", "sap_list_dumps"],
      ["abap-author", "sap_call_abap"],
      ["cts-ops", "sap_transport_import_history"],
    ] as const) {
      const ok = await callMcp(
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: tool, arguments: {} } },
        profile,
      );
      expect(ok.result?.structuredContent).toMatchObject({ tool, ok: true });
    }

    for (const [profile, tool] of [
      ["read-only", "sap_call_abap"],
      ["read-only", "sap_execute_function_module"],
      ["cts-ops", "sap_call_abap"],
      ["cts-ops", "sap_list_dumps"],
    ] as const) {
      const denied = await callMcp(
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: tool, arguments: {} } },
        profile,
      );
      expect(denied.error, `${profile} blocks ${tool}`).toMatchObject({ code: -32602 });
    }
  });

  it("persists sap.projectSettings across reloads, syncs sap.uiContext into sap_task_context, and resolves draft threadId", async () => {
    const projectRoot = makeRoot();
    const roBuilt = buildSapTestHandler({
      host: makeTestHost({ projectRoot, canOperate: false }),
      disposers,
    });
    await roBuilt.ready();
    expect(
      await (
        await roBuilt.handler(
          rpcReq("sap.projectSettings.get", { params: { projectId: "project-1" } }),
        )
      ).json(),
    ).toMatchObject({
      ok: true,
      data: {
        projectId: "project-1",
        workspaceRoot: canonicalWorkspacePath(projectRoot),
        isSapRepository: false,
      },
    });
    expect(
      (
        await roBuilt.handler(
          rpcReq("sap.projectSettings.set", {
            params: { projectId: "project-1", isSapRepository: true },
          }),
        )
      ).status,
    ).toBe(403);

    const opHost = makeTestHost({ projectRoot, canOperate: true });
    const opBuilt = buildSapTestHandler({ host: opHost, disposers });
    await opBuilt.ready();
    expect(
      await (
        await opBuilt.handler(
          rpcReq("sap.projectSettings.set", {
            params: {
              projectId: "project-1",
              isSapRepository: true,
              defaultProfileId: "prof-dev",
              autoAttachWorktrees: true,
              workflow: {
                atcGateMode: "block",
                atcCheckVariant: "Z_CUSTOM_ATC",
                autoSettleTrigger: "after_test",
                autoSettleAction: "settle_archive",
              },
              ui: { diffLayout: "split", se16RowLimit: 200, collapsePublicationSteps: false },
            },
          }),
        )
      ).json(),
    ).toMatchObject({
      ok: true,
      data: {
        isSapRepository: true,
        defaultProfileId: "prof-dev",
        workflow: { atcGateMode: "block", atcCheckVariant: "Z_CUSTOM_ATC" },
        ui: { diffLayout: "split", se16RowLimit: 200 },
      },
    });

    const reloaded = buildSapTestHandler({ host: opHost, disposers });
    await reloaded.ready();
    expect(
      await (
        await reloaded.handler(
          rpcReq("sap.projectSettings.get", { params: { workspaceRoot: projectRoot } }),
        )
      ).json(),
    ).toMatchObject({
      ok: true,
      data: { isSapRepository: true, defaultProfileId: "prof-dev", ui: { diffLayout: "split" } },
    });

    // uiContext sync + sap_task_context enrichment + draft threadId fallback on shared server
    expect(
      (
        await sharedBuilt.handler(
          rpcReq("sap.uiContext.set", {
            params: {
              workspaceId: sharedRoot,
              threadId: "thread-ctx-1",
              environment: LEGACY_TEST_TIER,
              transport: "DEVK900321",
              activeSurface: "view",
              activeTable: { tableName: "MARA", mode: "data", where: "MTART = 'FERT'" },
            },
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      await (
        await sharedBuilt.handler(
          rpcReq("sap.uiContext.get", {
            params: { workspaceId: sharedRoot, threadId: "thread-ctx-1" },
          }),
        )
      ).json(),
    ).toMatchObject({
      ok: true,
      data: {
        uiContext: { threadId: "thread-ctx-1", environment: "TEST", transport: "DEVK900321" },
      },
    });

    const mcpBody = (await (
      await sharedBuilt.handler(
        mcpReq(
          sharedBridge!.token,
          sharedRoot,
          {
            jsonrpc: "2.0",
            id: 9,
            method: "tools/call",
            params: { name: "sap_task_context", arguments: {} },
          },
          { "x-sap-ade-thread-id": "thread-ctx-1" },
        ),
      )
    ).json()) as { result: { content: ReadonlyArray<{ text: string }> } };
    expect(JSON.parse(mcpBody.result.content[0]!.text)).toMatchObject({
      uiContext: {
        environment: "TEST",
        transport: "DEVK900321",
        activeTable: { tableName: "MARA" },
      },
    });

    expect(
      await (
        await sharedBuilt.handler(
          rpcReq("sap.context", {
            params: {
              workspaceRoot: sharedRoot,
              threadId: "draft-first-thread-1",
              projectId: "project-1",
            },
          }),
        )
      ).json(),
    ).toMatchObject({
      ok: true,
      data: {
        receivedWorkspaceId: expect.stringMatching(/^wt:/u),
        receivedWorkspaceRoot: canonicalWorkspacePath(sharedRoot),
      },
    });
  });

  it("enforces PR writing style, ADR-0003 on sap.pr.merge / sap_pr_merge, PR push bridge, and native PR tool passthrough", async () => {
    const projectRoot = makeRoot();
    const built = buildSapTestHandler({
      host: makeTestHost({
        projectRoot,
        overrides: {
          getSourceControlWritingStyle: () =>
            Effect.succeed({
              mode: "custom",
              customInstructions: "Inherited T3 Code PR writing style.",
              followChangeRequestTemplates: true,
            }),
        },
      }),
      options: { goHost: writeMockGoDaemon(projectRoot, { contextReturnsBoundFalse: true }) },
      disposers,
    });
    await built.ready();

    expect(
      await (await built.handler(rpcReq("sap.settings", { params: {} }))).json(),
    ).toMatchObject({
      ok: true,
      data: {
        effectivePrWritingStyle: {
          mode: "inherit",
          source: "inherited",
          instructions: "Inherited T3 Code PR writing style.",
        },
      },
    });
    expect(
      await (
        await built.handler(
          rpcReq("sap.settingsSetPrWritingStyle", {
            params: {
              mode: "custom",
              customInstructions: "Authorization: Bearer secret_token_12345",
            },
          }),
        )
      ).json(),
    ).toMatchObject({ ok: false, code: "rpc_error" });
    expect(
      await (
        await built.handler(
          rpcReq("sap.settingsSetPrWritingStyle", {
            params: {
              revision: 3,
              mode: "custom",
              customInstructions: "SAP PR custom instructions.",
            },
          }),
        )
      ).json(),
    ).toMatchObject({
      ok: true,
      data: {
        effectivePrWritingStyle: {
          mode: "custom",
          source: "custom",
          instructions: "SAP PR custom instructions.",
        },
      },
    });

    expect(
      await (
        await built.handler(
          rpcReq("sap.pr.merge", {
            params: { prNumber: 9 },
            caller: { surface: "agent" as unknown as "panel", contributionId: "sap" },
          }),
        )
      ).json(),
    ).toMatchObject({ ok: false, code: "ADR_0003_HUMAN_APPROVAL_REQUIRED" });
    expect(
      await (
        await built.handler(
          rpcReq("sap.pr.merge", {
            params: { prNumber: 9 },
            caller: { surface: "panel", contributionId: "sap" },
          }),
        )
      ).json(),
    ).toMatchObject({ ok: true, data: { jobId: "job-merge-1" } });

    const receivedEvents: SapPrBridgeEvent[] = [];
    const unsubscribe = getActiveSapPrBridge()!.subscribePrEvents((e) => receivedEvents.push(e));
    await built.handler(
      rpcReq("sap.test.emitPrEvents", {
        params: {
          events: [
            { topic: "sap.pr.changed", payload: { prId: "pr-9", prNumber: 9 } },
            { topic: "sap.job.changed", payload: { prId: "pr-9", job: { id: "j-1" } } },
            { topic: "sap.pr.mergeProgress", payload: { prId: "pr-9", jobId: "j-1" } },
            { topic: "sap.pr.reviewSubmitted", payload: { prId: "pr-9", prNumber: 9 } },
          ],
        },
      }),
    );
    expect(receivedEvents.map((e) => e.topic)).toEqual([
      "sap.pr.changed",
      "sap.job.changed",
      "sap.pr.mergeProgress",
      "sap.pr.reviewSubmitted",
    ]);
    unsubscribe();

    const token = getActiveSapAdeMcpBridge()!.token;
    const callTool = async (name: string, args: Record<string, unknown>) =>
      (await (
        await built.handler(
          mcpReq(token, projectRoot, {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        )
      ).json()) as {
        error?: { code?: number; message?: string };
        result?: { structuredContent?: Record<string, unknown> };
      };

    expect(await callTool("sap_pr_merge", { prNumber: 9 })).toMatchObject({
      error: { code: -32602, message: expect.stringContaining("ADR-0003") },
    });
    for (const removed of [
      "sap_pr_reply",
      "sap_pr_close",
      "sap_propose_publish_batch",
      "sap_ui_confirm_publish_batch",
    ]) {
      expect(await callTool(removed, {})).toMatchObject({
        error: { code: -32602, message: `Unknown tool "${removed}".` },
      });
    }

    const steps30 = Array.from({ length: 30 }, (_, i) => ({
      tool: "sap_ddic_create_table",
      args: { name: `ZTAB_${i}` },
    }));
    expect(
      (
        await callTool("sap_pr_commit", {
          commitTitle: "Batch",
          prNumber: 1,
          dependsOn: 2,
          replaceSteps: true,
          steps: steps30,
        })
      ).result?.structuredContent,
    ).toMatchObject({
      tool: "sap_pr_commit",
      ok: true,
      arguments: { prNumber: 1, dependsOn: 2, replaceSteps: true, steps: steps30 },
    });
    expect(
      (await callTool("sap_pr_status", { prId: "pr_abc123", state: "all" })).result
        ?.structuredContent,
    ).toMatchObject({
      tool: "sap_pr_status",
      ok: true,
      arguments: { prId: "pr_abc123", state: "all" },
    });
  });
});

it.live("keeps WebSocket alive with pings and scopes sap.operations.progress by workspaceId", () =>
  Effect.gen(function* () {
    const projectRoot = makeRoot();
    const host = makeTestHost({ projectRoot });
    const goHost = writeMockGoDaemon(projectRoot);
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* Layer.build(
          HttpRouter.serve(
            makeSapAdeHttpLayer({ goHost, wsPingIntervalMs: 30 }).pipe(
              Layer.provide(sapFlagsLayer(true)),
              Layer.provide(Layer.succeed(SapAdeHostServices, host)),
            ),
            { disableLogger: true, disableListenLog: true },
          ),
        );
        const addr = (yield* HttpServer.HttpServer).address as NetAddress.InetAddress;
        const h = addr._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
        const allWs = openTestWs(`ws://${h}:${addr.port}/ws/sap-ade`);
        const scopedWs = openTestWs(`ws://${h}:${addr.port}/api/sap-ade/ws?workspaceId=wt:alpha`);
        yield* Effect.promise(() => Promise.all([allWs.opened, scopedWs.opened])).pipe(
          Effect.timeout("5 seconds"),
        );

        expect(yield* Effect.promise(allWs.next).pipe(Effect.timeout("5 seconds"))).toMatchObject({
          type: "ready",
          canOperate: true,
        });
        expect((yield* Effect.promise(scopedWs.next).pipe(Effect.timeout("5 seconds"))).type).toBe(
          "ready",
        );

        const ping1 = yield* Effect.promise(allWs.next).pipe(Effect.timeout("5 seconds"));
        const ping2 = yield* Effect.promise(allWs.next).pipe(Effect.timeout("5 seconds"));
        expect(ping1.type).toBe("ping");
        expect(ping2.type).toBe("ping");
        expect(ping1.timestamp).not.toBe(ping2.timestamp);

        const emitRes = yield* Effect.promise(() =>
          fetch(`http://${h}:${addr.port}/api/sap-ade/rpc/sap.test.emitProgress`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              params: {
                events: [
                  { workspaceId: "wt:other", planId: "plan-other", pct: 10 },
                  { workspaceId: "wt:alpha", planId: "plan-alpha", pct: 50 },
                ],
              },
            }),
          }),
        );
        expect(emitRes.status).toBe(200);

        const nextEvent = (ws: ReturnType<typeof openTestWs>) =>
          Effect.gen(function* () {
            for (let i = 0; i < 10; i += 1) {
              const frame = yield* Effect.promise(ws.next).pipe(Effect.timeout("5 seconds"));
              if (frame.type === "event") return frame;
            }
            throw new Error("Expected event frame");
          });

        expect(yield* nextEvent(allWs)).toMatchObject({
          topic: "sap.operations.progress",
          payload: { workspaceId: "wt:other", planId: "plan-other" },
        });
        expect(yield* nextEvent(allWs)).toMatchObject({
          topic: "sap.operations.progress",
          payload: { workspaceId: "wt:alpha", planId: "plan-alpha" },
        });
        expect(yield* nextEvent(scopedWs)).toMatchObject({
          topic: "sap.operations.progress",
          payload: { workspaceId: "wt:alpha", planId: "plan-alpha", pct: 50 },
        });

        yield* Effect.promise(() => Promise.all([allWs.close(), scopedWs.close()])).pipe(
          Effect.timeout("5 seconds"),
        );
      }),
    );
  }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
