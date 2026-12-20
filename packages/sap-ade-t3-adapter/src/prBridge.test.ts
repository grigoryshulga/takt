import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import type { RpcCaller } from "@sap-ade/core/ports";
import * as Effect from "effect/Effect";

import type { SapAdeGoHostClient } from "./goHostClient.ts";
import {
  SAP_PR_EVENT_TOPICS,
  SapPrBridgeError,
  createSapPrBridge,
  createSapPrWorkspaceProfileResolver,
  getActiveSapPrBridge,
  registerActiveSapPrBridge,
  type SapPrBridgeEvent,
} from "./prBridge.ts";
import type { SapAdePushTopic } from "./protocol.ts";

const makeStubEnv = (options?: {
  readonly isAgentCaller?: () => boolean;
  readonly defaultCaller?: RpcCaller;
}) => {
  const listeners = new Set<(topic: SapAdePushTopic, payload: Record<string, unknown>) => void>();
  const rpcCall = vi.fn<SapAdeGoHostClient["rpcCall"]>(async (method, params) => ({
    ok: true,
    data: { method, params },
  }));
  const bridge = createSapPrBridge({
    goHost: { rpcCall },
    subscribeTopic: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    ...(options?.isAgentCaller === undefined ? {} : { isAgentCaller: options.isAgentCaller }),
    ...(options?.defaultCaller === undefined ? {} : { defaultCaller: options.defaultCaller }),
  });
  const emit = (topic: SapAdePushTopic, payload: Record<string, unknown>) => {
    for (const listener of listeners) {
      listener(topic, payload);
    }
  };
  return { bridge, rpcCall, listeners, emit };
};

afterEach(() => {
  registerActiveSapPrBridge(null);
});

describe("SapPrBridge", () => {
  it("dispatches all 16 sap.pr.* RPCs and sap.jobs.list through GoHostClient", async () => {
    const { bridge, rpcCall } = makeStubEnv();

    await bridge.listPrs({ workspaceId: "ws-1", state: "open" });
    await bridge.getPr({ prNumber: 7 });
    await bridge.getActivity({ prNumber: 7, limit: 20 });
    await bridge.getDiff({ prNumber: 7 });
    await bridge.getDiffFileContents({ prNumber: 7, path: "src/zcl_demo.clas.abap" });
    await bridge.listJobs({ workspaceId: "ws-1", state: "active" });

    await bridge.recheck({ prNumber: 7, checks: ["syntax", "atc"] });
    await bridge.updatePr({ prNumber: 7, title: "Updated title" });
    await bridge.comment({ prNumber: 7, body: "Looks good" });
    await bridge.submitReview({ prNumber: 7, verdict: "approve", body: "Ship it" });
    await bridge.replyThread({ prNumber: 7, threadId: "th-1", body: "Fixed", resolve: true });
    await bridge.resolveThread({ prNumber: 7, threadId: "th-1", resolved: true });
    await bridge.close({ prNumber: 7, reason: "Superseded" });

    await bridge.merge({ prNumber: 7, expectedHeadCommitOid: "abc123" });
    await bridge.reconcile({ prNumber: 7 });
    await bridge.resumeMerge({ prNumber: 7, fromStep: 2 });
    await bridge.acceptSapState({ prNumber: 7, reason: "Synced externally" });

    const calledMethods = rpcCall.mock.calls.map(([method]) => method);
    expect(calledMethods).toEqual([
      "sap.pr.list",
      "sap.pr.get",
      "sap.pr.activity",
      "sap.pr.diff",
      "sap.pr.diffFileContents",
      "sap.jobs.list",
      "sap.pr.recheck",
      "sap.pr.update",
      "sap.pr.comment",
      "sap.pr.submitReview",
      "sap.pr.replyThread",
      "sap.pr.resolveThread",
      "sap.pr.close",
      "sap.pr.merge",
      "sap.pr.reconcile",
      "sap.pr.resumeMerge",
      "sap.pr.acceptSapState",
    ]);
  });

  it("propagates structured SapPrBridgeError when GoHostClient returns an RPC error", async () => {
    const { bridge, rpcCall } = makeStubEnv();
    rpcCall.mockResolvedValueOnce({
      ok: false,
      code: "SAP_PR_PARENT_NOT_MERGED",
      error: "Parent PR #3 must be merged first.",
      details: { parentPrNumber: 3 },
    });

    await expect(bridge.merge({ prNumber: 4 })).rejects.toMatchObject({
      name: "SapPrBridgeError",
      code: "SAP_PR_PARENT_NOT_MERGED",
      message: "Parent PR #3 must be merged first.",
      details: { parentPrNumber: 3 },
    });
  });

  it("ADR-0003: rejects agent surface calls on all 4 human-only PR RPCs with zero goHost calls", async () => {
    const { bridge, rpcCall } = makeStubEnv();
    const agentCaller = { surface: "agent" } as unknown as RpcCaller;

    const guardedCalls = [
      () => bridge.merge({ prNumber: 1 }, { caller: agentCaller }),
      () => bridge.reconcile({ prNumber: 1 }, { caller: agentCaller }),
      () => bridge.resumeMerge({ prNumber: 1 }, { caller: agentCaller }),
      () => bridge.acceptSapState({ prNumber: 1 }, { caller: agentCaller }),
    ];

    for (const invoke of guardedCalls) {
      await expect(invoke()).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof SapPrBridgeError && error.code === "ADR_0003_HUMAN_APPROVAL_REQUIRED",
      );
    }

    expect(rpcCall).not.toHaveBeenCalled();
  });

  it("ADR-0003: rejects human-only PR RPCs when deps.isAgentCaller() returns true, and allows human panel callers", async () => {
    let agentContext = true;
    const { bridge, rpcCall } = makeStubEnv({
      isAgentCaller: () => agentContext,
    });

    await expect(bridge.merge({ prNumber: 5 })).rejects.toMatchObject({
      code: "ADR_0003_HUMAN_APPROVAL_REQUIRED",
    });
    await expect(bridge.reconcile({ prNumber: 5 })).rejects.toMatchObject({
      code: "ADR_0003_HUMAN_APPROVAL_REQUIRED",
    });
    await expect(bridge.resumeMerge({ prNumber: 5 })).rejects.toMatchObject({
      code: "ADR_0003_HUMAN_APPROVAL_REQUIRED",
    });
    await expect(bridge.acceptSapState({ prNumber: 5 })).rejects.toMatchObject({
      code: "ADR_0003_HUMAN_APPROVAL_REQUIRED",
    });
    expect(rpcCall).not.toHaveBeenCalled();

    agentContext = false;
    await bridge.merge({ prNumber: 5 }, { caller: { surface: "panel", contributionId: "sap" } });
    expect(rpcCall).toHaveBeenCalledTimes(1);
    expect(rpcCall.mock.calls[0]?.[0]).toBe("sap.pr.merge");
  });

  it("delivers all 4 PR/Job push topics, filters unrelated topics, isolates errors, and unsubscribes idempotently", () => {
    const { bridge, listeners, emit } = makeStubEnv();
    const received: SapPrBridgeEvent[] = [];

    const unsubFaulty = bridge.subscribePrEvents(() => {
      throw new Error("boom");
    });
    const unsubHealthy = bridge.subscribePrEvents((event) => {
      received.push(event);
    });
    expect(listeners.size).toBe(2);

    emit("sap.settings.changed", { scope: "profiles" });
    emit("sap.binding.changed", { workspaceId: "ws-1" });
    for (const topic of SAP_PR_EVENT_TOPICS) {
      emit(topic, { prId: "pr-1", prNumber: 12 });
    }

    expect(received.map((event) => event.topic)).toEqual([
      "sap.pr.changed",
      "sap.job.changed",
      "sap.pr.mergeProgress",
      "sap.pr.reviewSubmitted",
    ]);

    unsubFaulty();
    unsubHealthy();
    unsubHealthy(); // idempotent
    expect(listeners.size).toBe(0);

    emit("sap.pr.changed", { prId: "pr-2" });
    expect(received).toHaveLength(4);
  });

  it("registers and clears the active singleton SapPrBridge", () => {
    expect(getActiveSapPrBridge()).toBeNull();
    const { bridge } = makeStubEnv();
    registerActiveSapPrBridge(bridge);
    expect(getActiveSapPrBridge()).toBe(bridge);
    registerActiveSapPrBridge(null);
    expect(getActiveSapPrBridge()).toBeNull();
  });

  it("resolves distinct profiles sharing the same SAP system, filters deleted profiles, and coalesces concurrent lookups", async () => {
    const rpcCall = vi.fn<SapAdeGoHostClient["rpcCall"]>(async (method) => {
      if (method === "sap.settings") {
        return {
          ok: true,
          data: {
            revision: 3,
            profiles: [
              { id: "prof-a", system: "dev-100", client: "100" },
              { id: "prof-b", system: "dev-100", client: "100" },
            ],
          },
        };
      }
      if (method === "sap.bindings.summary") {
        return {
          ok: true,
          data: {
            "/work/proj-a/wt-1": {
              workspaceId: "ws-a-1",
              profileId: "prof-a",
              systemId: "dev-100",
            },
            "/work/proj-b/wt-1": {
              workspaceId: "ws-b-1",
              profileId: "prof-b",
              systemId: "dev-100",
            },
            "/work/proj-deleted/wt-1": {
              workspaceId: "ws-del-1",
              profileId: "prof-deleted",
              systemId: "dev-100",
            },
          },
        };
      }
      return { ok: true, data: {} };
    });

    const resolveProfiles = createSapPrWorkspaceProfileResolver({
      goHost: { rpcCall },
      projectSettings: {
        get: () => ({ defaultProfileId: null }),
      } as never,
      workspace: {
        listWorkspaces: async () => ({
          workspaces: [
            { id: "ws-a-1", projectId: "proj-a", path: "/work/proj-a/wt-1" },
            { id: "ws-b-1", projectId: "proj-b", path: "/work/proj-b/wt-1" },
            { id: "ws-del-1", projectId: "proj-deleted", path: "/work/proj-deleted/wt-1" },
          ],
          truncated: false,
        }),
      } as never,
      host: {
        listActiveThreads: () => Effect.succeed([]),
      } as never,
    });

    const [projA, projB, projDeleted] = await Promise.all([
      resolveProfiles({ projectId: "proj-a", workspaceRoot: "/work/proj-a" }),
      resolveProfiles({ projectId: "proj-b", workspaceRoot: "/work/proj-b" }),
      resolveProfiles({ projectId: "proj-deleted", workspaceRoot: "/work/proj-deleted" }),
    ]);

    expect(projA).toEqual([{ profileId: "prof-a" }]);
    expect(projB).toEqual([{ profileId: "prof-b" }]);
    expect(projDeleted).toEqual([]);

    const settingsCalls = rpcCall.mock.calls.filter(([method]) => method === "sap.settings");
    const summaryCalls = rpcCall.mock.calls.filter(([method]) => method === "sap.bindings.summary");
    expect(settingsCalls).toHaveLength(1);
    expect(summaryCalls).toHaveLength(1);
  });

  it("falls back to sap.binding.get per active thread when sap.bindings.summary is empty", async () => {
    const rpcCall = vi.fn<SapAdeGoHostClient["rpcCall"]>(async (method, params) => {
      if (method === "sap.settings") {
        return {
          ok: true,
          data: {
            revision: 1,
            profiles: [
              { id: "prof-thread", system: "dev-100", client: "100" },
              { id: "prof-mixed", system: "dev-200", client: "200" },
              { id: "prof-unbound", system: "dev-300", client: "300" },
            ],
          },
        };
      }
      if (method === "sap.bindings.summary") {
        return { ok: true, data: {} };
      }
      if (method === "sap.binding.get") {
        const threadId = (params as { readonly threadId?: string }).threadId;
        if (threadId === "t-bound") {
          return {
            ok: true,
            data: { threadId, profileId: "prof-thread", mode: "bound" },
          };
        }
        if (threadId === "t-mixed") {
          return {
            ok: true,
            data: { threadId, profileId: "prof-mixed", mode: "mixed" },
          };
        }
        if (threadId === "t-deleted-profile") {
          return {
            ok: true,
            data: { threadId, profileId: "prof-missing", mode: "bound" },
          };
        }
        if (threadId === "t-unbound") {
          return {
            ok: true,
            data: { threadId, profileId: "prof-unbound", mode: "unbound" },
          };
        }
        return { ok: false, code: "not_found", error: "missing" };
      }
      return { ok: true, data: {} };
    });

    const resolveProfiles = createSapPrWorkspaceProfileResolver({
      goHost: { rpcCall },
      projectSettings: { get: () => ({ defaultProfileId: null }) } as never,
      workspace: {
        listWorkspaces: async () => ({ workspaces: [], truncated: false }),
      } as never,
      host: {
        listActiveThreads: () =>
          Effect.succeed([
            {
              id: "t-bound",
              projectId: "proj-1",
              deletedAt: null,
              archivedAt: null,
              worktreePath: "/work/proj-1/wt-1",
            },
            {
              id: "t-mixed",
              projectId: "proj-1",
              deletedAt: null,
              archivedAt: null,
              worktreePath: "/work/proj-1/wt-mixed",
            },
            {
              id: "t-deleted-profile",
              projectId: "proj-1",
              deletedAt: null,
              archivedAt: null,
              worktreePath: "/work/proj-1/wt-2",
            },
            {
              id: "t-unbound",
              projectId: "proj-1",
              deletedAt: null,
              archivedAt: null,
              worktreePath: "/work/proj-1/wt-3",
            },
            {
              id: "t-other-project",
              projectId: "proj-2",
              deletedAt: null,
              archivedAt: null,
              worktreePath: "/work/proj-2/wt-1",
            },
          ]),
      } as never,
    });

    const resolved = await resolveProfiles({
      projectId: "proj-1",
      workspaceRoot: "/work/proj-1",
    });

    expect(resolved).toEqual([{ profileId: "prof-thread" }, { profileId: "prof-mixed" }]);
    const bindingCalls = rpcCall.mock.calls.filter(([method]) => method === "sap.binding.get");
    expect(bindingCalls.map(([, params]) => (params as { threadId: string }).threadId)).toEqual([
      "t-bound",
      "t-mixed",
      "t-deleted-profile",
      "t-unbound",
    ]);
  });
});
