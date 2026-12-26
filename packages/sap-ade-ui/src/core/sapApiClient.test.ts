import { describe, expect, it, vi } from "vite-plus/test";
import {
  confirmOperationTimeoutMs,
  createSapApiClient,
  loadDiffSnapshotPayload,
  SapRpcError,
  type SapWebSocketLike,
} from "./sapApiClient";
import type { SapServerEvent } from "./sapRpcTypes";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

class FakeSocket implements SapWebSocketLike {
  onopen: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onclose: ((e: CloseEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  closed = false;
  close() {
    this.closed = true;
  }
  emit(data: unknown) {
    this.onmessage?.({
      data: typeof data === "string" ? data : JSON.stringify(data),
    } as MessageEvent);
  }
  drop() {
    this.onclose?.({} as CloseEvent);
  }
}

describe("sapApiClient HTTP & errors", () => {
  it("posts RPC envelope with caller, focus fallback, auth headers, and query params", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonRes({ ok: true, data: { path: "/tmp/a.diff" } }));
    const client = createSapApiClient(
      {
        environmentId: "env-1",
        httpBaseUrl: "https://takt.example/",
        query: { ticket: "t1" },
        credentials: "same-origin",
        getFocusedWorkspaceId: () => "ws-focus",
        getFocusedThreadId: () => "thr-focus",
        getAuthHeaders: async () => ({ Authorization: "Bearer tok" }),
      },
      { fetch: fetchMock },
    );
    const out = await client.request("sap.local.allDiff", { workspaceId: "ws-1" });
    expect(out.path).toBe("/tmp/a.diff");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://takt.example/api/sap-ade/rpc/sap.local.allDiff?ticket=t1");
    expect(init?.credentials).toBe("same-origin");
    expect(JSON.parse(String(init?.body))).toEqual({
      params: { workspaceId: "ws-1" },
      caller: {
        surface: "panel",
        contributionId: "sap",
        workspaceId: "ws-focus",
        threadId: "thr-focus",
      },
    });
  });

  it("skips focus fallback on sap.binding.* and retries 401 once when DPoP token refreshes", async () => {
    let calls = 0;
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (_u, init) => {
      calls += 1;
      const auth = (init?.headers as Record<string, string>)?.Authorization;
      if (calls === 1) return jsonRes({ ok: false, code: "auth_invalid", error: "expired" }, 401);
      return jsonRes({
        ok: true,
        data: { threadId: "t-1", profileId: "p-1", mode: "manual", version: 1, auth },
      });
    });
    const client = createSapApiClient(
      {
        environmentId: "env-1",
        httpBaseUrl: "https://takt.example",
        getFocusedWorkspaceId: () => "ws-focus",
        getFocusedThreadId: () => "thr-focus",
        getAuthHeaders: async ({ rejectedAccessToken }) => ({
          Authorization: rejectedAccessToken === "old" ? "DPoP fresh" : "DPoP old",
        }),
      },
      { fetch: fetchMock },
    );
    await client.request(
      "sap.binding.get",
      { threadId: "t-1" },
      { caller: { surface: "panel", contributionId: "sap", threadId: "t-1" } },
    );
    expect(calls).toBe(2);
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body));
    expect(body.caller.workspaceId).toBeUndefined();
    expect(body.caller.threadId).toBe("t-1");
  });

  it("classifies deterministic vs uncertain SapRpcError (ADR-0003 & CoreFailure)", async () => {
    const cases: Array<[Response | Error, boolean, string]> = [
      [
        jsonRes(
          { ok: false, code: "insufficient_scope", error: "no scope", requiredScope: "op" },
          403,
        ),
        true,
        "insufficient_scope",
      ],
      [
        jsonRes({ ok: false, code: "rpc_error", error: "uncertain", uncertain: true }, 400),
        false,
        "rpc_error",
      ],
      [jsonRes({ ok: false, code: "rpc_error", error: "timeout" }, 408), false, "rpc_error"],
      [jsonRes({ ok: false, code: "rpc_error", error: "srv" }, 502), false, "rpc_error"],
      [
        jsonRes({ ok: false, code: "DOMAIN_ERR", error: "bad", details: { x: 1 } }, 200),
        true,
        "DOMAIN_ERR",
      ],
      [
        jsonRes(
          {
            ok: false,
            code: "PARTIAL",
            error: "partial",
            failure: { code: "PARTIAL", effect: "partial", retry: "after_reconcile" },
          },
          409,
        ),
        false,
        "PARTIAL",
      ],
      [new TypeError("offline"), false, "network_error"],
    ];
    for (const [resp, det, code] of cases) {
      const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => {
        if (resp instanceof Error) throw resp;
        return resp;
      });
      const client = createSapApiClient(
        { environmentId: "e", httpBaseUrl: "https://takt.example" },
        { fetch: fetchMock },
      );
      await expect(client.request("sap.settings", {})).rejects.toMatchObject({
        name: "SapRpcError",
        code,
        deterministicRejection: det,
      });
    }
  });

  it("reads health, propagates external abort, hydrates diff snapshot, and scales confirmOperationTimeoutMs", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonRes({
          ok: true,
          enabled: true,
          version: "1",
          canOperate: true,
          secretProtection: { backend: "keychain", protected: true },
          goSidecar: { available: true, executable: "sap" },
        }),
      )
      .mockResolvedValueOnce(
        jsonRes({
          ok: true,
          data: {
            rawText: "diff",
            contentBytes: 4,
            contentDigest: "abc",
            document: { files: [], warnings: [] },
          },
        }),
      );
    const client = createSapApiClient(
      { environmentId: "e", httpBaseUrl: "https://takt.example" },
      { fetch: fetchMock },
    );
    expect((await client.getHealth()).enabled).toBe(true);
    const snap = await loadDiffSnapshotPayload(client, "ws-1", { token: "tok-1", path: "/a.diff" });
    expect(snap?.rawText).toBe("diff");
    expect(snap?.token).toBe("tok-1");
    expect(confirmOperationTimeoutMs(1)).toBe(180_000);
    expect(confirmOperationTimeoutMs(10)).toBe(600_000);

    const ctrl = new AbortController();
    ctrl.abort(new Error("user-cancel"));
    await expect(client.request("sap.settings", {}, { signal: ctrl.signal })).rejects.toThrow(
      "user-cancel",
    );
  });
});

describe("sapApiClient WebSocket", () => {
  it("shares one socket, parses events, drops malformed frames, and reconciles on reconnect", async () => {
    const sockets: FakeSocket[] = [];
    const reconnectRef: { run: (() => void) | null } = { run: null };
    const client = createSapApiClient(
      { environmentId: "e", httpBaseUrl: "https://takt.example", query: { ticket: "t" } },
      {
        createWebSocket: () => {
          const s = new FakeSocket();
          sockets.push(s);
          return s;
        },
        scheduleReconnect: (task) => {
          reconnectRef.run = task;
          return () => {
            reconnectRef.run = null;
          };
        },
      },
    );
    const events: SapServerEvent[] = [];
    const ready: boolean[] = [];
    const u1 = client.subscribeEvents((e) => events.push(e), {
      onReady: ({ reconnected }) => ready.push(reconnected),
    });
    const u2 = client.subscribeEvents(() => {});
    await Promise.resolve();
    await Promise.resolve();
    expect(sockets).toHaveLength(1);
    sockets[0]!.emit({ type: "ready", canOperate: true, timestamp: 1 });
    sockets[0]!.emit({
      type: "event",
      topic: "sap.panel.open",
      payload: { panel: "worktree", workspaceId: "ws-1" },
      timestamp: 2,
    });
    sockets[0]!.emit({
      type: "event",
      topic: "sap.binding.changed",
      payload: { threadId: "t-1", profileId: "", source: "manual" },
      timestamp: 3,
    });
    sockets[0]!.emit({
      type: "event",
      topic: "sap.operations.progress",
      payload: {
        workspaceId: "ws-1",
        planId: "p-1",
        kind: "batch",
        phase: "step_running",
        state: "submitting",
        stepIndex: 1,
        totalSteps: 2,
        pct: 50,
      },
      timestamp: 4,
    });
    sockets[0]!.emit({
      type: "event",
      topic: "sap.operations.progress",
      payload: { workspaceId: "ws-1" },
      timestamp: 5,
    });
    sockets[0]!.emit({
      type: "event",
      topic: "sap.notification",
      payload: { body: "Done", tone: "success" },
      timestamp: 6,
    });
    expect(events.map((e) => e.topic)).toEqual([
      "sap.navigation",
      "sap.binding.changed",
      "sap.operations.progress",
      "sap.notification",
    ]);
    sockets[0]!.drop();
    reconnectRef.run?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(sockets).toHaveLength(2);
    sockets[1]!.emit({ type: "ready", canOperate: true, timestamp: 7 });
    expect(ready).toEqual([false, true]);
    expect(events.slice(-2).map((e) => e.topic)).toEqual([
      "sap.binding.changed",
      "sap.operations.changed",
    ]);
    u1();
    expect(sockets[1]!.closed).toBe(false);
    u2();
    expect(sockets[1]!.closed).toBe(true);
    expect(
      new SapRpcError({ message: "m", httpStatus: 500, deterministicRejection: false }).code,
    ).toBe("worker_error");
  });
});
